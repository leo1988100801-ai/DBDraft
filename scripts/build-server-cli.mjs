#!/usr/bin/env node
// 打包服务器版命令行（Linux x64，不依赖 Electron）：
//   release-server/dbdraft-<版本>-linux-x64/
//     bin/dbdraft              启动脚本
//     lib/dbdraft.cjs          主机部分（连接数据库、加密保存密码等）
//     lib/cli-core.cjs …       命令行核心，和桌面版同一份
//     lib/node/bin/node        官方 Node（Linux x64）
// 用法：node scripts/build-server-cli.mjs [--skip-node] [--package]
//   --skip-node  不下载 Node（本机调试时用本机的 node 运行 lib/dbdraft.cjs）
//   --package    打 .tar.gz；装了 nfpm 时再打 .rpm、.deb（在 Linux 上执行）
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const NODE_VERSION = process.env.DBDRAFT_SERVER_NODE_VERSION ?? '24.20.0';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(
    fs.readFileSync(path.join(root, 'package.json'), 'utf8')
);
const outRoot = path.join(root, 'release-server');
const name = `dbdraft-${version}-linux-x64`;
const out = path.join(outRoot, name);
const lib = path.join(out, 'lib');
const skipNode = process.argv.includes('--skip-node');
const pack = process.argv.includes('--package');

const run = (command, args, options = {}) => {
    const result = spawnSync(command, args, { stdio: 'inherit', ...options });
    if (result.status !== 0) {
        throw new Error(
            `${command} ${args.join(' ')} 失败（${result.status}）`
        );
    }
};

// 和桌面版主进程相同的外部依赖和替身；electron 只在桌面版的代码路径里按需加载，服务器版不会走到。
// *.node：Linux 上 npm ci 会编译 ssh2 可选的原生加速模块，不打包，ssh2 找不到时用纯 JS 实现。
const nodeBundle = {
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    legalComments: 'none',
    logLevel: 'error',
    external: [
        'electron',
        'pg-native',
        'cloudflare:sockets',
        'cpu-features',
        '*.node',
    ],
    alias: {
        '@azure/identity': './electron/db/drivers/azure-stub.cjs',
        '@azure/keyvault-keys': './electron/db/drivers/azure-stub.cjs',
        '@azure/core-auth': './electron/db/drivers/azure-stub.cjs',
    },
};

async function buildFiles() {
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(path.join(out, 'bin'), { recursive: true });
    fs.mkdirSync(lib, { recursive: true });
    // 命令行核心：和桌面版同一个构建脚本，产物在 dist-electron。
    run(process.execPath, [path.join(root, 'scripts', 'build-cli.mjs')], {
        cwd: root,
    });
    for (const file of ['cli-core.cjs', 'cli-sql-import.cjs']) {
        fs.copyFileSync(
            path.join(root, 'dist-electron', file),
            path.join(lib, file)
        );
    }
    await build({
        ...nodeBundle,
        entryPoints: [path.join(root, 'electron/cli/server-main.cjs')],
        outfile: path.join(lib, 'dbdraft.cjs'),
        define: { __DBDRAFT_VERSION__: JSON.stringify(version) },
    });
    await build({
        ...nodeBundle,
        entryPoints: [path.join(root, 'electron/db/drivers/sqlite-child.cjs')],
        outfile: path.join(lib, 'sqlite-child.cjs'),
    });
    const launcher = path.join(out, 'bin', 'dbdraft');
    // 启动脚本必须是 LF 换行，仓库里的文件在 Windows 上可能被转成 CRLF。
    fs.writeFileSync(
        launcher,
        fs
            .readFileSync(
                path.join(root, 'scripts/server-cli/dbdraft.sh'),
                'utf8'
            )
            .replace(/\r\n/g, '\n')
    );
    fs.chmodSync(launcher, 0o755);
    for (const file of ['LICENSE', 'NOTICE.md']) {
        if (fs.existsSync(path.join(root, file))) {
            fs.copyFileSync(path.join(root, file), path.join(out, file));
        }
    }
    fs.copyFileSync(
        path.join(root, 'scripts/server-cli/README.txt'),
        path.join(out, 'README.txt')
    );
}

async function download(url) {
    const response = await fetch(url);
    if (!response.ok)
        throw new Error(`下载失败：${url}（HTTP ${response.status}）`);
    return Buffer.from(await response.arrayBuffer());
}

async function addNode() {
    const base = `node-v${NODE_VERSION}-linux-x64`;
    const dist = `https://nodejs.org/dist/v${NODE_VERSION}`;
    const tmp = path.join(outRoot, '.download');
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    console.log(`下载 ${dist}/${base}.tar.xz`);
    const archive = await download(`${dist}/${base}.tar.xz`);
    const sums = (await download(`${dist}/SHASUMS256.txt`)).toString('utf8');
    const expected = sums
        .split('\n')
        .find((line) => line.trim().endsWith(`  ${base}.tar.xz`))
        ?.split(/\s+/)[0];
    const actual = createHash('sha256').update(archive).digest('hex');
    if (!expected || expected !== actual) {
        throw new Error(
            `Node 安装包校验失败：期望 ${expected}，实际 ${actual}`
        );
    }
    const file = path.join(tmp, `${base}.tar.xz`);
    fs.writeFileSync(file, archive);
    run('tar', ['-xJf', file, '-C', tmp]);
    const nodeDir = path.join(lib, 'node');
    fs.mkdirSync(path.join(nodeDir, 'bin'), { recursive: true });
    fs.copyFileSync(
        path.join(tmp, base, 'bin', 'node'),
        path.join(nodeDir, 'bin', 'node')
    );
    fs.chmodSync(path.join(nodeDir, 'bin', 'node'), 0o755);
    fs.copyFileSync(
        path.join(tmp, base, 'LICENSE'),
        path.join(nodeDir, 'LICENSE')
    );
    fs.rmSync(tmp, { recursive: true, force: true });
}

function packageAll() {
    const tarball = path.join(outRoot, `${name}.tar.gz`);
    fs.rmSync(tarball, { force: true });
    run('tar', [
        '-czf',
        tarball,
        '-C',
        outRoot,
        '--owner=0',
        '--group=0',
        name,
    ]);
    console.log(`已生成 ${tarball}`);
    const nfpm = spawnSync('nfpm', ['--version'], { stdio: 'ignore' });
    if (nfpm.status !== 0) {
        console.warn('没有找到 nfpm，跳过 .rpm、.deb');
        return;
    }
    // nfpm 不展开 contents 里的环境变量，这里直接替换后写一份配置。
    // 版本按语义化版本写（如 3.1.0-beta.1），nfpm 拆出预发布部分，rpm、deb 各自转换。
    const config = path.join(outRoot, 'nfpm.yaml');
    fs.writeFileSync(
        config,
        fs
            .readFileSync(
                path.join(root, 'scripts/server-cli/nfpm.yaml'),
                'utf8'
            )
            .replaceAll('${DBDRAFT_VERSION}', version)
            .replaceAll('${DBDRAFT_SERVER_DIR}', out)
    );
    for (const packager of ['rpm', 'deb']) {
        run('nfpm', [
            'package',
            '--config',
            config,
            '--packager',
            packager,
            '--target',
            outRoot,
        ]);
    }
}

await buildFiles();
if (!skipNode) await addNode();
if (pack) packageAll();
console.log(`服务器版命令行已就绪：${out}`);
