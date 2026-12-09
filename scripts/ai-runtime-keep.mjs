#!/usr/bin/env node
// Builds scripts/ai-runtime-keep.json, the package whitelist used by
// prepare-ai-runtime.mjs, from runtime traces recorded with
// DBDRAFT_AI_TRACE. Regenerate after bumping DSH_VERSION: prepare with
// --no-prune, run the desktop app with DBDRAFT_AI_TRACE=<file>, exercise
// chat, skills, MCP tools, proposals and a resumed session, then run
// node scripts/ai-runtime-keep.mjs <trace>...
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appDir = path.join(root, 'ai-runtime', 'app');
const modules = path.join(appDir, 'node_modules');
const target = path.join(root, 'scripts', 'ai-runtime-keep.json');
const traces = process.argv.slice(2);
if (traces.length === 0) {
    console.error('用法：node scripts/ai-runtime-keep.mjs <追踪文件>...');
    process.exit(1);
}

const normalize = (file) => {
    const text = file.replace(/\\/g, '/');
    return process.platform === 'win32' ? text.toLowerCase() : text;
};
const prefix = `${normalize(modules)}/`;

const installed = new Map();
for (const name of fs.readdirSync(modules)) {
    if (name.startsWith('.')) continue;
    const names = name.startsWith('@')
        ? fs.readdirSync(path.join(modules, name)).map((c) => `${name}/${c}`)
        : [name];
    for (const full of names) installed.set(normalize(full), full);
}

/** The top-level package a file belongs to, or null outside node_modules. */
const packageOf = (file) => {
    const norm = normalize(file);
    if (!norm.startsWith(prefix)) return null;
    const parts = norm.slice(prefix.length).split('/');
    const key = parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
    return installed.get(key) ?? null;
};

const keep = new Set();
for (const trace of traces) {
    for (const entry of fs.readFileSync(trace, 'utf8').split(/\r?\n/)) {
        let file = null;
        if (entry.startsWith('file:')) file = fileURLToPath(entry);
        else if (entry.startsWith('dlopen:')) file = entry.slice(7);
        else if (entry.startsWith('read:')) {
            file = entry.slice(5);
            // Plugin discovery reads every manifest; that alone is not use.
            if (/[\\/]package\.json$/.test(file)) file = null;
        }
        const name = file && packageOf(file);
        if (name) keep.add(name);
    }
}

const manifest = (name) =>
    JSON.parse(
        fs.readFileSync(path.join(modules, name, 'package.json'), 'utf8')
    );
const depsOf = (pkg) =>
    Object.keys({
        ...pkg.dependencies,
        ...pkg.optionalDependencies,
        ...pkg.peerDependencies,
    });

// The harness resolves profile plugins from a package that declares them,
// so every kept package needs a kept declarer.
const declarers = new Map();
for (const name of installed.values()) {
    for (const dep of depsOf(manifest(name))) {
        if (!declarers.has(dep)) declarers.set(dep, []);
        declarers.get(dep).push(name);
    }
}
const rootDeps = new Set(
    depsOf(
        JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'))
    )
);
const dirSize = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).reduce((total, entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return total + dirSize(full);
        return entry.isFile() ? total + fs.statSync(full).size : total;
    }, 0);
let added = true;
while (added) {
    added = false;
    for (const name of [...keep].sort()) {
        if (rootDeps.has(name)) continue;
        const candidates = declarers.get(name) ?? [];
        if (candidates.some((d) => keep.has(d))) continue;
        const pick = candidates
            .map((d) => ({ d, size: dirSize(path.join(modules, d)) }))
            .sort((a, b) => a.size - b.size)[0];
        if (!pick) continue;
        keep.add(pick.d);
        added = true;
        console.log(`补充声明方 ${pick.d}（声明了 ${name}）`);
    }
}

// Native prebuilds differ per platform; keep the family, not one build.
const PLATFORM_BUILD =
    /^(.+-)(win32|darwin|linux)-(x64|arm64|ia32)(-msvc|-gnu|-musl)?$/;
const packages = [
    ...new Set([...keep].map((n) => n.replace(PLATFORM_BUILD, '$1*'))),
].sort();

const dshVersion = manifest('@deepseek-ai/dsh').version;
const { overrides } = fs.existsSync(target)
    ? JSON.parse(fs.readFileSync(target, 'utf8'))
    : {};
fs.writeFileSync(
    target,
    `${JSON.stringify({ dshVersion, overrides, packages }, null, 4)}\n`
);
console.log(
    `已写入 ${target}：dsh ${dshVersion}，保留 ${packages.length} 个包`
);
