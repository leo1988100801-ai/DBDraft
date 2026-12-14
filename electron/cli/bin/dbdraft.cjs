// DBDraft 命令行启动脚本：用安装包自带的 Node 拉起无窗口的 DBDraft（--cli），
// 转发标准输出、标准错误和退出码。直接运行图形程序时终端不等待它结束，也拿不到退出码。
const { spawn } = require('node:child_process');
const path = require('node:path');

const resources = path.resolve(__dirname, '..');
const defaultExe =
    {
        win32: path.join(resources, '..', 'DBDraft.exe'),
        darwin: path.join(resources, '..', 'MacOS', 'DBDraft'),
    }[process.platform] ?? path.join(resources, '..', 'dbdraft');
const exe = process.env.DBDRAFT_EXE || defaultExe;

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const userData = process.env.DBDRAFT_USER_DATA_DIR;
// dbdraft mcp 的标准输入是 MCP 消息，经 IPC 转给 DBDraft（Windows 上 DBDraft 主进程读不到管道传来的标准输入）。
const args = process.argv.slice(2);
const mcpMode =
    args[0] === 'mcp' && !args.includes('--help') && !args.includes('-h');

const child = spawn(
    exe,
    [...(userData ? [`--user-data-dir=${userData}`] : []), '--cli', ...args],
    // detached：Windows 上不放进“父进程结束就强制结束”的作业里，Unix 上不和终端同一进程组收 Ctrl+C。
    // 启动脚本被关掉时 DBDraft 从 IPC 断开得知，先停下数据库里的语句再退出。
    {
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
        detached: true,
        env,
    }
);
if (mcpMode) {
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
        if (child.connected) child.send({ type: 'mcp-in', chunk });
    });
    process.stdin.on('end', () => {
        if (child.connected) child.send({ type: 'mcp-end' });
    });
}
// Windows 上 Electron 启动时会先往标准输出写一个换行，去掉它，免得 JSON 和 MCP 消息前多一行。
let started = false;
child.stdout.on('data', (chunk) => {
    let data = chunk;
    if (!started) {
        const text = data.toString('latin1');
        const skip = text.startsWith('\r\n')
            ? 2
            : text.startsWith('\n')
              ? 1
              : 0;
        data = data.subarray(skip);
        if (!data.length) return;
        started = true;
    }
    if (!process.stdout.write(data)) {
        child.stdout.pause();
        process.stdout.once('drain', () => child.stdout.resume());
    }
});
// Chromium 自己的日志（如 "[1234:1214/185358.781:ERROR:...]"）不是命令的输出，设置 DBDRAFT_CLI_DEBUG 时才显示。
const chromiumLog = /^\[\d+:\d+\/\d+\.\d+:[A-Z]+:/;
let pendingErr = '';
const writeErr = (lines) => {
    const kept = lines.filter(
        (line) => process.env.DBDRAFT_CLI_DEBUG || !chromiumLog.test(line)
    );
    if (kept.length) process.stderr.write(`${kept.join('\n')}\n`);
};
child.stderr.setEncoding('utf8');
child.stderr.on('data', (text) => {
    const lines = (pendingErr + text).split(/\r?\n/);
    pendingErr = lines.pop();
    writeErr(lines);
});
child.stderr.on('end', () => {
    if (pendingErr) writeErr([pendingErr]);
});
child.on('error', (error) => {
    process.stderr.write(
        `错误：无法启动 DBDraft（${exe}）：${error.message}\n`
    );
    process.exitCode = 1;
});
// DBDraft 拉起的进程（如 open 打开的界面）会继承输出管道，管道可能一直不关；
// 所以以 DBDraft 退出为准，再给半秒读完管道里剩下的输出。
let drainTimer;
const finish = () => {
    clearTimeout(drainTimer);
    child.stdout.destroy();
    child.stderr.destroy();
    if (pendingErr) writeErr([pendingErr]);
    pendingErr = '';
    if (child.connected) child.disconnect();
};
child.on('exit', (code) => {
    process.exitCode = code ?? 1;
    drainTimer = setTimeout(finish, 500);
});
child.on('close', finish);
// DBDraft 要密码时在终端里读，不回显；不是交互终端（如被 Agent 调用）或 MCP 模式时回答 null。
function readSecret(label) {
    const input = process.stdin;
    if (!input.isTTY || mcpMode) return Promise.resolve(null);
    return new Promise((resolve) => {
        process.stderr.write(label);
        input.setRawMode(true);
        input.setEncoding('utf8');
        input.resume();
        let value = '';
        const finish = (result) => {
            input.removeListener('data', onData);
            input.setRawMode(false);
            input.pause();
            process.stderr.write('\n');
            resolve(result);
        };
        const onData = (text) => {
            for (const ch of text) {
                if (ch === '\r' || ch === '\n') return finish(value || null);
                if (ch === '\u0003') {
                    finish(null);
                    child.kill();
                    process.exit(130);
                }
                if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
                else if (ch >= ' ') value += ch;
            }
        };
        input.on('data', onData);
    });
}
child.on('message', (message) => {
    if (message?.type !== 'prompt-secret') return;
    readSecret(String(message.label ?? '密码：')).then((value) => {
        if (child.connected) {
            child.send({ type: 'prompt-result', id: message.id, value });
        }
    });
});
// 第一次 Ctrl+C 让 DBDraft 停下数据库里正在执行的语句再退出；再按一次或 10 秒没退出就直接结束。
let interrupted = false;
const interrupt = () => {
    if (interrupted || !child.connected) {
        child.kill();
        process.exit(130);
    }
    interrupted = true;
    process.stderr.write('正在取消……再按一次 Ctrl+C 直接结束\n');
    child.send({ type: 'cancel' }, () => {});
    setTimeout(() => {
        child.kill();
        process.exit(130);
    }, 10000).unref();
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
    process.on(signal, interrupt);
}
