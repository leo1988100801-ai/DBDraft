// 命令行模式（DBDraft --cli <命令> ...）：不开窗口、不申请单实例锁，执行一条命令后退出。
// 命令本身在打包好的 cli-core.cjs 里，这里只提供文件读取、版本和连接授权状态。
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const {
    connectionStatus,
    getGrants,
    getPassword,
    getSshSecret,
    setPassword,
    copyPassword,
    copyCliGrant,
    removeConnection,
} = require('../connection-secrets.cjs');
const { closeAll: closeAllSessions } = require('../db/sessions.cjs');
const { closeAllTunnels } = require('../db/ssh-tunnel.cjs');
const { fetchMetadata } = require('../db/index.cjs');
const {
    isOpenInGui,
    writeAtomic,
    touchRecent,
    projectSummary,
} = require('../projects.cjs');
const {
    runQuery,
    explainSql,
    exportQuery,
    cancelRunning,
} = require('./cli-query.cjs');
const { addCliHistory } = require('./cli-history.cjs');
const { appendLog, pruneLog } = require('../exec-log.cjs');
const { agentEnv, serverCommand } = require('./agent-install.cjs');

const withExit = (message, exitCode) =>
    Object.assign(new Error(message), { exitCode });

// 本次运行里用户在终端亲手输入过密码的连接：读一次库结构建项目不需要“允许命令行使用”。
const typedThisRun = new Set();
const secretKey = (scope, id) => `${scope}/${id}`;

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

// 核心已经检查过授权，这里再查一次：没勾“允许命令行使用”或没存密码时，主进程不填密码。
function cliConnection(scope, connection, { allowTyped = false } = {}) {
    const typed =
        allowTyped && typedThisRun.has(secretKey(scope, connection?.id));
    if (!typed && !getGrants(scope, connection?.id, connection).cli) {
        throw withExit(
            '这个连接没有允许命令行使用，请在 DBDraft 里勾选“允许命令行使用”',
            3
        );
    }
    const password = getPassword(scope, connection.id);
    if (!password) {
        throw new Error('本机没有保存这个连接的密码，请在 DBDraft 里填写');
    }
    const ssh = connection.ssh?.host ? connection.ssh : undefined;
    const sshSecret = ssh ? (getSshSecret(scope, connection.id) ?? '') : '';
    if (ssh && ssh.auth !== 'key' && !sshSecret) {
        throw new Error(
            '本机没有保存这个连接的跳板机密码，请在 DBDraft 的连接设置里填写并勾选“记住密码”'
        );
    }
    return {
        name: connection.name,
        host: connection.host,
        port: connection.port,
        user: connection.user,
        database: connection.database,
        ssl: connection.ssl,
        password,
        ...(ssh
            ? {
                  ssh: {
                      host: ssh.host,
                      port: ssh.port,
                      user: ssh.user,
                      auth: ssh.auth,
                      keyPath: ssh.keyPath,
                      secret: sshSecret,
                  },
              }
            : {}),
    };
}

// 执行过的（含只读检查没通过的）都记进项目的执行历史和本机的执行日志；记录失败不影响命令本身。
async function recorded(request, run, summarize, { source, action }) {
    const started = Date.now();
    const base = {
        sql: request.sql,
        connectionId: request.connection?.id,
        connectionName: request.connection?.name,
        database: request.connection?.database,
    };
    const save = (entry) => {
        appendLog({
            ...base,
            source,
            action,
            at: started,
            projectId: request.projectId,
            projectName: request.projectName,
            env: request.connection?.env,
            databaseType: request.databaseType,
            ok: entry.ok,
            ms: entry.ms,
            error: entry.error,
            returned: entry.rows,
            file: entry.file,
            tx: { state: 'auto' },
        });
        try {
            addCliHistory(request.projectId, { ...base, ...entry });
        } catch {
            // 忽略
        }
    };
    try {
        const result = await run();
        save({
            ok: true,
            ms: result.ms ?? Date.now() - started,
            ...summarize(result),
        });
        return result;
    } catch (error) {
        save({
            ok: false,
            ms: Date.now() - started,
            error: error?.message ?? String(error),
        });
        throw error;
    }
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

const backupStamp = () => {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
};

function writeProject({ file, content, overwrite, backup = true }) {
    if (isOpenInGui(file)) {
        throw withExit(
            `项目正在 DBDraft 里打开：${file}。请先在界面里关闭这个项目再执行`,
            3
        );
    }
    let backupFile;
    if (fs.existsSync(file)) {
        if (!overwrite) {
            throw withExit(`文件已存在：${file}。要覆盖请加 --force`, 2);
        }
        if (backup) {
            backupFile = `${file}.${backupStamp()}.bak`;
            fs.copyFileSync(file, backupFile);
        }
    }
    writeAtomic(file, content);
    touchRecent(file, projectSummary(content));
    return backupFile ? { backup: backupFile } : {};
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

// source：执行日志里的发起方，命令行为 cli，AI 工具经 MCP 调用为 mcp。
function createHost(source = 'cli') {
    return {
        version: app.getVersion(),
        mcpCommand: serverCommand,
        agentEnv,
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
        writeFile: (file, data) => {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, data);
        },
        connectionStatus,
        fetchMetadata: ({ scope, connection, databaseType, query }) =>
            fetchMetadata({
                databaseType,
                connection: cliConnection(scope, connection, {
                    allowTyped: true,
                }),
                query,
            }),
        askPassword: async ({ scope, connectionId, label }) => {
            const password = await promptSecret(label);
            if (!password) return false;
            setPassword(scope, connectionId, password);
            typedThisRun.add(secretKey(scope, connectionId));
            return true;
        },
        copyConnection: ({ from, to }) => {
            const fromRef = { scope: from.scope, id: from.connection.id };
            const toRef = { scope: to.scope, id: to.connection.id };
            return {
                password: copyPassword(fromRef, toRef),
                cli: copyCliGrant(fromRef, toRef, from.connection),
            };
        },
        forgetConnection: ({ scope, connectionId }) => {
            removeConnection(scope, connectionId);
            typedThisRun.delete(secretKey(scope, connectionId));
        },
        projectOpenInGui: (file) => isOpenInGui(file),
        writeProject,
        openInGui,
        importSql: ({ sql, databaseType }) =>
            require(path.join(__dirname, 'cli-sql-import.cjs')).importSql({
                sql,
                databaseType,
            }),
        query: (request) => {
            const connection = cliConnection(request.scope, request.connection);
            return recorded(
                request,
                () =>
                    runQuery({
                        databaseType: request.databaseType,
                        connection,
                        sql: request.sql,
                        limit: request.limit,
                    }),
                (result) => ({ rows: result.rows.length }),
                { source, action: 'query' }
            );
        },
        explain: (request) => {
            const connection = cliConnection(request.scope, request.connection);
            return recorded(
                { ...request, sql: `EXPLAIN ${request.sql}` },
                () =>
                    explainSql({
                        databaseType: request.databaseType,
                        connection,
                        sql: request.sql,
                    }),
                () => ({}),
                { source, action: 'explain' }
            );
        },
        exportQuery: (request) => {
            const connection = cliConnection(request.scope, request.connection);
            fs.mkdirSync(path.dirname(request.file), { recursive: true });
            return recorded(
                request,
                () =>
                    exportQuery({
                        databaseType: request.databaseType,
                        connection,
                        sql: request.sql,
                        file: request.file,
                        format: request.format,
                        options: request.options,
                    }),
                (result) => ({ rows: result.rows, file: result.file }),
                { source, action: 'export' }
            );
        },
    };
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

// 共用的界面代码里有调试输出，混进标准输出会破坏 JSON；设置 DBDRAFT_CLI_DEBUG 时改写到标准错误。
function quietConsole() {
    const debug = !!process.env.DBDRAFT_CLI_DEBUG;
    for (const level of ['log', 'info', 'debug', 'warn', 'error', 'trace']) {
        console[level] = debug
            ? (...items) => process.stderr.write(`${items.join(' ')}\n`)
            : () => {};
    }
}

// dbdraft mcp：启动脚本把标准输入经 IPC 转过来，每行一条 JSON-RPC 消息；回复写标准输出，也是一行一条。
// 启动脚本的标准输入关闭时退出。DBDraft 就绪前收到的内容先存着。
const mcpInput = { chunks: [], ended: false, wake: null };

function feedMcp(message) {
    if (message?.type === 'mcp-in') mcpInput.chunks.push(String(message.chunk));
    else if (message?.type === 'mcp-end') mcpInput.ended = true;
    else return;
    const wake = mcpInput.wake;
    mcpInput.wake = null;
    wake?.();
}

async function serveMcp(core, args) {
    const host = createHost('mcp');
    host.cancelRunning = () => {
        cancelRunning().catch(() => {});
    };
    let session;
    try {
        session = core.startMcp(args, host);
    } catch (error) {
        await write(
            process.stderr,
            `错误：${error?.message ?? String(error)}\n`
        );
        return typeof error?.code === 'number' ? error.code : 1;
    }
    const send = (message) =>
        write(process.stdout, `${JSON.stringify(message)}\n`);
    const pending = new Set();
    const receive = (line) => {
        let message;
        try {
            message = JSON.parse(line);
        } catch {
            send({
                jsonrpc: '2.0',
                id: null,
                error: { code: -32700, message: '消息不是合法的 JSON' },
            });
            return;
        }
        const job = session
            .handle(message)
            .then((reply) => reply && send(reply))
            .catch(() => {});
        pending.add(job);
        job.finally(() => pending.delete(job));
    };
    let buffer = '';
    for (;;) {
        while (mcpInput.chunks.length) {
            buffer += mcpInput.chunks.shift();
            let end;
            while ((end = buffer.indexOf('\n')) >= 0) {
                const line = buffer.slice(0, end).trim();
                buffer = buffer.slice(end + 1);
                if (line) receive(line);
            }
        }
        if (mcpInput.ended || !process.connected) break;
        await new Promise((resolve) => {
            mcpInput.wake = resolve;
        });
    }
    if (buffer.trim()) receive(buffer.trim());
    await Promise.allSettled([...pending]);
    return 0;
}

const isMcp = (args) =>
    args[0] === 'mcp' && !args.includes('--help') && !args.includes('-h');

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
                exitCode = await serveMcp(core, args.slice(1));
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
