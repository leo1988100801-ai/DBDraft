#!/usr/bin/env node
// Prepares ai-runtime/ for packaging: a standalone Node 24 plus the
// DeepSeek Harness packages, without the optional office/voice/web UI
// payloads. Usage: node scripts/prepare-ai-runtime.mjs [--skip-node]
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

/** Packages pulled in transitively that DBDraft never loads. */
const PRUNE = [
    /^@deepseek-ai[\\/]libreoffice-kit/,
    /^@deepseek-ai[\\/]dsh-web-frontend$/,
    /^@deepseek-ai[\\/]dsh-experimental-client-ui-forge$/,
    /^@deepseek-ai[\\/]dsh-experimental-inspector$/,
    /^@deepseek-ai[\\/]dsh-client-ui-sidebar-documentpreview$/,
    /^@img$/,
    /^sherpa-onnx/,
];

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

function installHarness() {
    fs.mkdirSync(appDir, { recursive: true });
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
    for (const name of candidates) {
        if (PRUNE.some((pattern) => pattern.test(name))) {
            fs.rmSync(path.join(modules, name), {
                recursive: true,
                force: true,
            });
            console.log(`已移除 ${name}`);
        }
    }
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
