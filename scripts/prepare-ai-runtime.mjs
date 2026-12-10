#!/usr/bin/env node
// Prepares ai-runtime/ for packaging: a standalone Node 24 plus the
// DeepSeek Harness packages DBDraft actually loads (scripts/ai-runtime-keep.json).
// Usage: node scripts/prepare-ai-runtime.mjs [--skip-node] [--no-prune]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NODE_VERSION = process.env.DBDRAFT_AI_NODE_VERSION ?? '24.20.0';
const DSH_VERSION = process.env.DBDRAFT_DSH_VERSION ?? '0.2.2-rc.5';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'ai-runtime');
const appDir = path.join(out, 'app');
const skipNode = process.argv.includes('--skip-node');
const noPrune = process.argv.includes('--no-prune');
const keepFile = path.join(root, 'scripts', 'ai-runtime-keep.json');

/** Fallback when the whitelist was traced against another dsh version. */
const PRUNE = [
    /^@deepseek-ai[\\/]libreoffice-kit/,
    /^@deepseek-ai[\\/]dsh-web-frontend$/,
    /^@deepseek-ai[\\/]dsh-experimental-client-ui-forge$/,
    /^@deepseek-ai[\\/]dsh-experimental-inspector$/,
    /^@deepseek-ai[\\/]dsh-client-ui-sidebar-documentpreview$/,
    /^@img$/,
    /^sherpa-onnx/,
];

/**
 * Loaded only on demand, so a single traced run misses them: pi-ai loads each
 * protocol's SDK when a route uses it, and attachments load sharp for images.
 */
const LAZY_PACKAGES = ['@anthropic-ai/sdk', '@google/genai', 'sharp'];

/** The packages plus everything they depend on, as installed at the top level. */
function lazyClosure(modules) {
    const found = new Set();
    const queue = [...LAZY_PACKAGES];
    while (queue.length) {
        const name = queue.shift();
        if (found.has(name)) continue;
        const manifest = path.join(modules, name, 'package.json');
        if (!fs.existsSync(manifest)) continue;
        found.add(name);
        const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
        queue.push(
            ...Object.keys({
                ...pkg.dependencies,
                ...pkg.optionalDependencies,
            })
        );
    }
    return found;
}

const run = (command, args, options = {}) => {
    const result = spawnSync(command, args, {
        stdio: 'inherit',
        shell: process.platform === 'win32',
        ...options,
    });
    if (result.status !== 0) {
        throw new Error(
            `${command} ${args.join(' ')} 失败（${result.status}）`
        );
    }
};

const dirSize = (dir) => {
    let total = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) total += dirSize(full);
        else if (entry.isFile()) total += fs.statSync(full).size;
    }
    return total;
};

/**
 * Never loaded at runtime: Node does not strip types inside node_modules.
 * Markdown other than READMEs and changelogs stays, since skills and prompts
 * are shipped as .md.
 * 说明文档可能带语言后缀，如 README.zh.md、README.i18n.yaml。
 */
const STRIP_FILE =
    /(\.d\.[cm]?ts|\.[cm]?ts|\.map|^(readme|changelog|history)(\.[a-z0-9]+)*)$/i;

function stripFiles(dir) {
    let removed = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            removed += stripFiles(full);
        } else if (entry.isFile() && STRIP_FILE.test(entry.name)) {
            removed += fs.statSync(full).size;
            fs.rmSync(full);
        }
    }
    return removed;
}

function installHarness() {
    fs.mkdirSync(appDir, { recursive: true });
    const keep = JSON.parse(fs.readFileSync(keepFile, 'utf8'));
    fs.writeFileSync(
        path.join(appDir, 'package.json'),
        JSON.stringify(
            {
                name: 'dbdraft-ai-runtime',
                private: true,
                type: 'module',
                dependencies: {
                    '@deepseek-ai/dsh': DSH_VERSION,
                    '@deepseek-ai/dsh-sdk-client': DSH_VERSION,
                },
                ...(keep.dshVersion === DSH_VERSION && keep.overrides
                    ? { overrides: keep.overrides }
                    : {}),
            },
            null,
            2
        )
    );
    run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], {
        cwd: appDir,
    });
    const modules = path.join(appDir, 'node_modules');
    const candidates = fs
        .readdirSync(modules)
        .flatMap((name) =>
            name.startsWith('@')
                ? fs
                      .readdirSync(path.join(modules, name))
                      .map((child) => path.join(name, child))
                : [name]
        );
    if (noPrune) return;
    const stripped = stripFiles(modules);
    console.log(
        `移除类型声明、源码映射和说明文件 ${(stripped / 1024 / 1024).toFixed(0)} MB`
    );
    const remove = (name) =>
        fs.rmSync(path.join(modules, name), { recursive: true, force: true });
    if (keep.dshVersion !== DSH_VERSION) {
        console.warn(
            `ai-runtime-keep.json 对应 dsh ${keep.dshVersion}，当前为 ${DSH_VERSION}，只做基础裁剪。` +
                '请按 scripts/ai-runtime-keep.mjs 的说明重新生成白名单。'
        );
        for (const name of candidates) {
            if (PRUNE.some((pattern) => pattern.test(name))) remove(name);
        }
        return;
    }
    const posix = (name) => name.replace(/\\/g, '/');
    const lazy = lazyClosure(modules);
    const kept = (name) =>
        lazy.has(posix(name)) ||
        keep.packages.some((entry) =>
            entry.endsWith('*')
                ? posix(name).startsWith(entry.slice(0, -1))
                : posix(name) === entry
        );
    let removed = 0;
    for (const name of candidates) {
        if (kept(name)) continue;
        remove(name);
        removed++;
    }
    for (const scope of fs.readdirSync(modules)) {
        const dir = path.join(modules, scope);
        if (scope.startsWith('@') && fs.readdirSync(dir).length === 0) {
            fs.rmdirSync(dir);
        }
    }
    const missing = keep.packages.filter(
        (entry) =>
            !entry.endsWith('*') &&
            !fs.existsSync(path.join(modules, entry, 'package.json'))
    );
    console.log(`按白名单移除 ${removed} 个未使用的包`);
    if (missing.length) console.warn(`白名单中未安装：${missing.join('、')}`);
}

async function downloadNode() {
    const platform = { win32: 'win', darwin: 'darwin', linux: 'linux' }[
        process.platform
    ];
    const arch = process.env.DBDRAFT_AI_NODE_ARCH ?? process.arch;
    const ext = platform === 'win' ? 'zip' : 'tar.xz';
    const base = `node-v${NODE_VERSION}-${platform}-${arch}`;
    const url = `https://nodejs.org/dist/v${NODE_VERSION}/${base}.${ext}`;
    const tmp = path.join(out, '.download');
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    const archive = path.join(tmp, `${base}.${ext}`);
    console.log(`下载 ${url}`);
    const response = await fetch(url);
    if (!response.ok)
        throw new Error(`下载 Node 失败：HTTP ${response.status}`);
    fs.writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
    run('tar', [ext === 'zip' ? '-xf' : '-xJf', archive, '-C', tmp], {
        shell: false,
    });
    const nodeDir = path.join(out, 'node');
    fs.rmSync(nodeDir, { recursive: true, force: true });
    if (platform === 'win') {
        fs.mkdirSync(nodeDir, { recursive: true });
        fs.copyFileSync(
            path.join(tmp, base, 'node.exe'),
            path.join(nodeDir, 'node.exe')
        );
    } else {
        fs.mkdirSync(path.join(nodeDir, 'bin'), { recursive: true });
        fs.copyFileSync(
            path.join(tmp, base, 'bin', 'node'),
            path.join(nodeDir, 'bin', 'node')
        );
        fs.chmodSync(path.join(nodeDir, 'bin', 'node'), 0o755);
    }
    fs.copyFileSync(
        path.join(tmp, base, 'LICENSE'),
        path.join(nodeDir, 'LICENSE')
    );
    fs.rmSync(tmp, { recursive: true, force: true });
}

installHarness();
if (!skipNode) await downloadNode();
console.log(
    `AI 运行环境已就绪：${out}（${(dirSize(out) / 1024 / 1024).toFixed(0)} MB）`
);
