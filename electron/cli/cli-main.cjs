// 命令行模式（DBDraft --cli <命令> ...）：不开窗口、不申请单实例锁，执行一条命令后退出。
// 命令本身在打包好的 cli-core.cjs 里，这里只提供文件读取、版本和连接授权状态。
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { connectionStatus } = require('../connection-secrets.cjs');
const { closeAll: closeAllSessions } = require('../db/sessions.cjs');

/** 返回 --cli 之后的参数；不是命令行模式时返回 null。 */
function cliArgsOf(argv) {
    const index = argv.indexOf('--cli');
    return index < 0 ? null : argv.slice(index + 1);
}

const write = (stream, text) =>
    new Promise((resolve) => {
        if (!text) return resolve();
        stream.write(text, () => resolve());
    });

function createHost() {
    return {
        version: app.getVersion(),
        cwd: process.cwd(),
        resolvePath: (base, target) => path.resolve(base, target),
        readText: (file) => fs.readFileSync(file, 'utf8'),
        exists: (file) => fs.existsSync(file),
        listDir: (dir) => {
            try {
                return fs.readdirSync(dir);
            } catch {
                return [];
            }
        },
        connectionStatus,
    };
}

function runCliMode(args) {
    app.disableHardwareAcceleration();
    app.dock?.hide();
    let exitCode = 1;
    app.on('window-all-closed', () => {});
    // 必须走正常退出再带上退出码，否则首次生成的加密密钥可能来不及写盘。
    app.on('will-quit', (event) => {
        event.preventDefault();
        app.removeAllListeners('will-quit');
        closeAllSessions()
            .catch(() => {})
            .finally(() => setImmediate(() => app.exit(exitCode)));
    });
    app.whenReady()
        .then(async () => {
            // 打包后与 main.cjs 同在 dist-electron 目录。
            const core = require(path.join(__dirname, 'cli-core.cjs'));
            const result = await core.runCli(args, createHost());
            await write(process.stdout, result.stdout);
            await write(process.stderr, result.stderr);
            exitCode = result.code;
        })
        .catch(async (error) => {
            await write(
                process.stderr,
                `错误：${error?.message ?? String(error)}\n`
            );
            exitCode = 1;
        })
        .finally(() => app.quit());
}

module.exports = { cliArgsOf, runCliMode };
