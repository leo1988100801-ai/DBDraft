// 命令行模式（DBDraft --cli <命令> ...）：不开窗口、不申请单实例锁，执行一条命令后退出。
// 命令本身在打包好的 cli-core.cjs 里，本机能力见 cli-host.cjs；这里只放和 Electron 有关的部分。
const { app } = require('electron');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { closeAll: closeAllSessions } = require('../db/sessions.cjs');
const { closeAllTunnels } = require('../db/ssh-tunnel.cjs');
const { isOpenInGui, touchRecent, projectSummary } = require('../projects.cjs');
const { pruneLog } = require('../exec-log.cjs');
const { agentEnv, serverCommand } = require('./agent-install.cjs');
const {
    createHost: createSharedHost,
    serveMcp,
    quietConsole,
    isMcp,
    write,
    cancelRunning,
} = require('./cli-host.cjs');

/** 返回 --cli 之后的参数；不是命令行模式时返回 null。 */
function cliArgsOf(argv) {
    const index = argv.indexOf('--cli');
    return index < 0 ? null : argv.slice(index + 1);
}

// 密码由启动脚本在终端里读（不回显），经 IPC 传过来；不是交互终端时得到 null。
let promptSeq = 0;
const promptWaiters = new Map();

function promptSecret(label) {
    if (!process.send || !process.connected) return Promise.resolve(null);
    const id = ++promptSeq;
    return new Promise((resolve) => {
        promptWaiters.set(id, resolve);
        process.send({ type: 'prompt-secret', id, label });
    });
}

// 打开图形界面：已经开着时由单实例机制转给现有窗口。
function openInGui(file) {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const userData = app.commandLine.getSwitchValue('user-data-dir');
    const child = spawn(
        process.execPath,
        [...(userData ? [`--user-data-dir=${userData}`] : []), file],
        { detached: true, stdio: 'ignore', env }
    );
    child.unref();
}

const createHost = (source = 'cli') =>
    createSharedHost({
        source,
        version: app.getVersion(),
        mcpCommand: serverCommand,
        agentEnv,
        promptSecret,
        isOpenInGui,
        afterWriteProject: (file, content) =>
            touchRecent(file, projectSummary(content)),
        openInGui,
    });

// dbdraft mcp：启动脚本把标准输入经 IPC 转过来。DBDraft 就绪前收到的内容先存着。
const mcpInput = { chunks: [], ended: false, wake: null };

function feedMcp(message) {
    if (message?.type === 'mcp-in') mcpInput.chunks.push(String(message.chunk));
    else if (message?.type === 'mcp-end') mcpInput.ended = true;
    else return;
    const wake = mcpInput.wake;
    mcpInput.wake = null;
    wake?.();
}

async function nextMcpChunk() {
    for (;;) {
        if (mcpInput.chunks.length) return mcpInput.chunks.shift();
        if (mcpInput.ended || !process.connected) return null;
        await new Promise((resolve) => {
            mcpInput.wake = resolve;
        });
    }
}

// 启动脚本收到 Ctrl+C 时经 IPC 发来 cancel；启动脚本被关掉（IPC 断开）时同样取消并退出。
function listenForCancel() {
    if (!process.send) return;
    process.stdout.on('error', () => {});
    process.stderr.on('error', () => {});
    process.on('message', (message) => {
        if (message?.type === 'cancel') cancelRunning().catch(() => {});
        feedMcp(message);
        if (message?.type === 'prompt-result') {
            promptWaiters.get(message.id)?.(
                typeof message.value === 'string' ? message.value : null
            );
            promptWaiters.delete(message.id);
        }
    });
    process.on('disconnect', () => {
        feedMcp({ type: 'mcp-end' });
        cancelRunning()
            .catch(() => {})
            .finally(() => app.quit());
    });
}

function runCliMode(args) {
    quietConsole();
    listenForCancel();
    // 不能改 sessionData：密码的加密密钥（Local State）跟着它走。界面开着时缓存目录被占用的报错由启动脚本过滤。
    app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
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
            .finally(() => {
                closeAllTunnels();
                setImmediate(() => app.exit(exitCode));
            });
    });
    app.whenReady()
        .then(async () => {
            // 打包后与 main.cjs 同在 dist-electron 目录。
            const core = require(path.join(__dirname, 'cli-core.cjs'));
            pruneLog();
            if (isMcp(args)) {
                if (args.includes('--http')) {
                    await write(
                        process.stderr,
                        '错误：桌面版不提供 HTTP 方式的 MCP 服务，请在服务器上安装服务器版命令行后运行 dbdraft mcp --http\n'
                    );
                    exitCode = 2;
                    return;
                }
                exitCode = await serveMcp(
                    core,
                    args.slice(1),
                    createHost('mcp'),
                    nextMcpChunk
                );
                return;
            }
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
