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

const child = spawn(
    exe,
    [
        ...(userData ? [`--user-data-dir=${userData}`] : []),
        '--cli',
        ...process.argv.slice(2),
    ],
    // detached：Windows 上不放进“父进程结束就强制结束”的作业里，Unix 上不和终端同一进程组收 Ctrl+C。
    // 启动脚本被关掉时 DBDraft 从 IPC 断开得知，先停下数据库里的语句再退出。
    {
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
        detached: true,
        env,
    }
);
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
child.on('close', (code) => {
    process.exitCode = code ?? 1;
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
