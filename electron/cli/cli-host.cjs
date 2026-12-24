// 命令行核心（cli-core.cjs）用到的本机能力：读写文件、连接授权和密码、执行只读查询并记录。
// 桌面版（DBDraft --cli）和服务器版（不依赖 Electron）共用，差别由 options 传入。
const fs = require('node:fs');
const path = require('node:path');
const {
    connectionStatus,
    getGrants,
    getPassword,
    getSshSecret,
    setPassword,
    setSshSecret,
    setGrants,
    copyPassword,
    copyCliGrant,
    removeConnection,
} = require('../connection-secrets.cjs');
const { fetchMetadata } = require('../db/index.cjs');
const {
    runQuery,
    explainSql,
    exportQuery,
    cancelRunning,
} = require('./cli-query.cjs');
const { addCliHistory } = require('./cli-history.cjs');
const { appendLog } = require('../exec-log.cjs');

const withExit = (message, exitCode) =>
    Object.assign(new Error(message), { exitCode });

const FILE_DATABASES = new Set(['sqlite']);

// 本次运行里用户在终端亲手输入过密码的连接：读一次库结构建项目不需要“允许命令行使用”。
const typedThisRun = new Set();
const secretKey = (scope, id) => `${scope}/${id}`;

const write = (stream, text) =>
    new Promise((resolve) => {
        if (!text) return resolve();
        stream.write(text, () => resolve());
    });

const DESKTOP_HINTS = {
    allow: '这个连接没有允许命令行使用，请在 DBDraft 里勾选“允许命令行使用”',
    password: '本机没有保存这个连接的密码，请在 DBDraft 里填写',
    sshSecret:
        '本机没有保存这个连接的跳板机密码，请在 DBDraft 的连接设置里填写并勾选“记住密码”',
};

// 核心已经检查过授权，这里再查一次：没有“允许命令行使用”或没有密码时不填密码。
function cliConnection(
    options,
    { scope, connection, databaseType },
    { allowTyped = false } = {}
) {
    const hint = (kind) => {
        const text = (options.hints ?? DESKTOP_HINTS)[kind];
        return typeof text === 'function' ? text(connection) : text;
    };
    const fileDb = FILE_DATABASES.has(databaseType);
    // 读库结构建项目时（allowTyped），本机文件库和刚在终端输入过密码的连接一样，不要求已授权。
    const typed =
        allowTyped &&
        (fileDb || typedThisRun.has(secretKey(scope, connection?.id)));
    if (!typed && !getGrants(scope, connection?.id, connection).cli) {
        throw withExit(hint('allow'), 3);
    }
    const password = fileDb
        ? ''
        : (options.envSecret?.(scope, connection, 'password') ??
          getPassword(scope, connection.id));
    if (!fileDb && !password) throw new Error(hint('password'));
    const ssh = connection.ssh?.host ? connection.ssh : undefined;
    const sshSecret = ssh
        ? (options.envSecret?.(scope, connection, 'ssh') ??
          getSshSecret(scope, connection.id) ??
          '')
        : '';
    if (ssh && ssh.auth !== 'key' && !sshSecret) {
        throw new Error(hint('sshSecret'));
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

const backupStamp = () => {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
};

/** Write to a temp file first so a crash never leaves a half-written project. */
function writeAtomic(filePath, content) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, content, 'utf8');
    try {
        fs.renameSync(tmp, filePath);
    } catch (error) {
        // Windows refuses to rename over a file another process holds open.
        fs.copyFileSync(tmp, filePath);
        fs.rmSync(tmp, { force: true });
        if (!fs.existsSync(filePath)) throw error;
    }
}

/**
 * options：
 * - source：执行日志里的发起方，命令行为 cli，AI 工具经 MCP 调用为 mcp
 * - version、edition（desktop | server）、mcpCommand、agentEnv
 * - promptSecret(label)：在终端里读密码（不回显），不是交互终端时得到 null
 * - promptLine(label)：在终端里读一行（回显），不是交互终端时得到 null；服务器版授权确认用
 * - isOpenInGui(file)、afterWriteProject(file, content)、openInGui(file)
 * - envSecret(scope, connection, kind)：服务器版从环境变量取密码（kind 为 password 或 ssh）
 * - hints：连接不可用时的提示
 */
function createHost(options) {
    const source = options.source ?? 'cli';
    const isOpenInGui = options.isOpenInGui ?? (() => false);
    const connectionOf = (request, extra) =>
        cliConnection(options, request, extra);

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
        options.afterWriteProject?.(file, content);
        return backupFile ? { backup: backupFile } : {};
    }

    const host = {
        version: options.version,
        edition: options.edition ?? 'desktop',
        mcpCommand: options.mcpCommand,
        agentEnv: options.agentEnv,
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
        connectionStatus: (scope, connections) => {
            const status = connectionStatus(scope, connections);
            if (!options.envSecret) return status;
            for (const c of Array.isArray(connections) ? connections : []) {
                const s = status[c.id];
                if (!s) continue;
                if (options.envSecret(scope, c, 'password')) {
                    s.hasPassword = true;
                }
                if (options.envSecret(scope, c, 'ssh')) s.hasSshSecret = true;
            }
            return status;
        },
        fetchMetadata: async ({ scope, connection, databaseType, query }) =>
            fetchMetadata({
                databaseType,
                connection: connectionOf(
                    { scope, connection, databaseType },
                    { allowTyped: true }
                ),
                query,
            }),
        askPassword: async ({ scope, connectionId, label, ssh }) => {
            const password = await options.promptSecret(label);
            if (!password) return false;
            (ssh ? setSshSecret : setPassword)(scope, connectionId, password);
            if (!ssh) typedThisRun.add(secretKey(scope, connectionId));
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
        ...(options.openInGui ? { openInGui: options.openInGui } : {}),
        importSql: ({ sql, databaseType }) =>
            require(path.join(__dirname, 'cli-sql-import.cjs')).importSql({
                sql,
                databaseType,
            }),
        query: async (request) => {
            const connection = connectionOf(request);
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
        explain: async (request) => {
            const connection = connectionOf(request);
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
        exportQuery: async (request) => {
            const connection = connectionOf(request);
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
    if (options.promptLine) {
        host.confirm = (label) => options.promptLine(label);
        host.setCliGrant = ({ scope, connection, allow }) =>
            setGrants(scope, connection.id, { cli: !!allow }, connection);
    }
    return host;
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

/**
 * dbdraft mcp：每行一条 JSON-RPC 消息，回复写标准输出，也是一行一条。
 * nextChunk() 返回下一段输入，输入结束时返回 null。
 */
async function serveMcp(core, args, host, nextChunk) {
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
        const chunk = await nextChunk();
        if (chunk === null) break;
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, end).trim();
            buffer = buffer.slice(end + 1);
            if (line) receive(line);
        }
    }
    if (buffer.trim()) receive(buffer.trim());
    await Promise.allSettled([...pending]);
    return 0;
}

const isMcp = (args) =>
    args[0] === 'mcp' && !args.includes('--help') && !args.includes('-h');

module.exports = {
    createHost,
    serveMcp,
    quietConsole,
    isMcp,
    write,
    writeAtomic,
    cancelRunning,
};
