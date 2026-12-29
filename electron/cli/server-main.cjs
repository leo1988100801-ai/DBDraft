// 服务器版命令行（Linux，没有图形界面）：用自带的 Node 直接运行，不依赖 Electron。
// 配置和数据在 ~/.config/dbdraft（可用 DBDRAFT_HOME 改）；密码用 dbdraft conn password 加密保存，
// 或用环境变量 DBDRAFT_PASSWORD_<连接标识> 提供；“允许命令行使用”用 dbdraft conn allow 在终端里确认。
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { setDataDir } = require('../data-dir.cjs');
const { setSecretCipher } = require('../connection-secrets.cjs');
const { createFileCipher } = require('./server-secrets.cjs');
const { closeAll: closeAllSessions } = require('../db/sessions.cjs');
const {
    closeAllTunnels,
    setHostKeyConfirmer,
} = require('../db/ssh-tunnel.cjs');
const { pruneLog } = require('../exec-log.cjs');
const {
    createHost,
    serveMcp,
    quietConsole,
    isMcp,
    write,
    cancelRunning,
} = require('./cli-host.cjs');
const { serveMcpHttp } = require('./mcp-http.cjs');

/* global __DBDRAFT_VERSION__ */
const VERSION =
    typeof __DBDRAFT_VERSION__ === 'string' ? __DBDRAFT_VERSION__ : 'dev';

function homeDir() {
    if (process.env.DBDRAFT_HOME) return path.resolve(process.env.DBDRAFT_HOME);
    const config =
        process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
    return path.join(config, 'dbdraft');
}

// ---- 终端输入：MCP 模式和不是交互终端时一律得到 null ----

let interactive = false;

function readFromTty(label, { hidden }) {
    const input = process.stdin;
    if (!interactive) return Promise.resolve(null);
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
                if (ch === '\u0003' || ch === '\u0004') {
                    finish(null);
                    process.exit(130);
                }
                if (ch === '\u007f' || ch === '\b') {
                    if (value && !hidden) process.stderr.write('\b \b');
                    value = value.slice(0, -1);
                } else if (ch >= ' ') {
                    value += ch;
                    if (!hidden) process.stderr.write(ch);
                }
            }
        };
        input.on('data', onData);
    });
}

const promptSecret = (label) => readFromTty(label, { hidden: true });
const promptLine = (label) => readFromTty(label, { hidden: false });

// ---- 环境变量里的密码 ----

let envName = null;
function envSecret(scope, connection, kind) {
    const name = envName?.(connection?.id, kind);
    const value = name ? process.env[name] : undefined;
    return typeof value === 'string' && value ? value : null;
}

const serverHints = {
    allow: (c) =>
        `这个连接没有允许命令行使用，请执行 dbdraft conn allow ${c.name}（要在交互终端里确认）`,
    password: (c) =>
        `本机没有保存这个连接的密码：执行 dbdraft conn password ${c.name}，或设置环境变量 ${envName(c.id, 'password')}`,
    sshSecret: (c) =>
        `本机没有保存这个连接的跳板机密码：执行 dbdraft conn password ${c.name}，或设置环境变量 ${envName(c.id, 'ssh')}`,
};

function agentEnv() {
    const home = process.env.DBDRAFT_TEST_AGENT_HOME || os.homedir();
    return {
        home,
        appData: path.join(home, 'AppData', 'Roaming'),
        platform: process.platform,
        codexHome: process.env.CODEX_HOME,
        copilotHome: process.env.COPILOT_HOME,
        join: path.join,
        exists: fs.existsSync,
    };
}

// 启动脚本（bin/dbdraft）把自己的路径放在 DBDRAFT_LAUNCHER 里，Agent 配置写这个路径。
const mcpCommand = () => ({
    command: process.env.DBDRAFT_LAUNCHER || 'dbdraft',
    args: ['mcp'],
});

const hostFor = (source) =>
    createHost({
        source,
        version: VERSION,
        edition: 'server',
        mcpCommand,
        agentEnv,
        promptSecret,
        promptLine,
        envSecret,
        hints: serverHints,
    });

function mcpReader() {
    const queue = [];
    let ended = false;
    let wake = null;
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
        queue.push(chunk);
        wake?.();
    });
    process.stdin.on('end', () => {
        ended = true;
        wake?.();
    });
    return async () => {
        for (;;) {
            if (queue.length) return queue.shift();
            if (ended) return null;
            await new Promise((resolve) => {
                wake = resolve;
            });
            wake = null;
        }
    };
}

// 第一次 Ctrl+C 停下数据库里正在执行的语句再退出；再按一次或 10 秒没退出就直接结束。
function listenForInterrupt() {
    let interrupted = false;
    const interrupt = () => {
        if (interrupted) process.exit(130);
        interrupted = true;
        process.stderr.write('正在取消……再按一次 Ctrl+C 直接结束\n');
        cancelRunning().catch(() => {});
        setTimeout(() => process.exit(130), 10000).unref();
    };
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
}

async function main(args) {
    quietConsole();
    process.stdout.on('error', () => {});
    process.stderr.on('error', () => {});
    const mcp = isMcp(args);
    interactive = !mcp && !!process.stdin.isTTY;
    setDataDir(homeDir());
    setSecretCipher(createFileCipher(homeDir()));
    setHostKeyConfirmer(
        interactive
            ? async ({ host, port, fingerprint, keyType }) =>
                  (
                      await promptLine(
                          `第一次连接跳板机 ${host}:${port}，主机密钥（${keyType}）指纹：\n  ${fingerprint}\n核对无误后输入 yes 信任这台跳板机：`
                      )
                  )
                      ?.trim()
                      .toLowerCase() === 'yes'
            : null,
        {
            unknownHint: (where, fingerprint) =>
                `第一次连接跳板机 ${where}，需要在交互终端里执行一次（如 dbdraft schema --conn <连接名>），核对并确认主机密钥指纹（${fingerprint}）。`,
        }
    );
    const core = require(path.join(__dirname, 'cli-core.cjs'));
    envName = core.secretEnvName;
    pruneLog();
    if (mcp) {
        const mcpArgs = args.slice(1);
        const options = core.mcpOptions(mcpArgs, hostFor('mcp'));
        if (options.http) {
            return serveMcpHttp({
                options,
                version: VERSION,
                newSession: () => {
                    const host = hostFor('mcp');
                    host.cancelRunning = () => {
                        cancelRunning().catch(() => {});
                    };
                    return core.startMcp(mcpArgs, host);
                },
            });
        }
        return serveMcp(core, mcpArgs, hostFor('mcp'), mcpReader());
    }
    listenForInterrupt();
    const result = await core.runCli(args, hostFor('cli'));
    await write(process.stdout, result.stdout);
    await write(process.stderr, result.stderr);
    return result.code;
}

main(process.argv.slice(2))
    .catch(async (error) => {
        await write(
            process.stderr,
            `错误：${error?.message ?? String(error)}\n`
        );
        return typeof error?.code === 'number' ? error.code : 1;
    })
    .then(async (code) => {
        await closeAllSessions().catch(() => {});
        closeAllTunnels();
        process.exit(code);
    });
