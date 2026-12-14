// 命令行模式（DBDraft --cli <命令> ...）：不开窗口、不申请单实例锁，执行一条命令后退出。
// 命令本身在打包好的 cli-core.cjs 里，这里只提供文件读取、版本和连接授权状态。
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const {
    connectionStatus,
    getGrants,
    getPassword,
} = require('../connection-secrets.cjs');
const { closeAll: closeAllSessions } = require('../db/sessions.cjs');
const { fetchMetadata } = require('../db/index.cjs');
const { runQuery, exportQuery, cancelRunning } = require('./cli-query.cjs');
const { addCliHistory } = require('./cli-history.cjs');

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
function cliConnection(scope, connection) {
    if (!getGrants(scope, connection?.id, connection).cli) {
        throw Object.assign(
            new Error(
                '这个连接没有允许命令行使用，请在 DBDraft 里勾选“允许命令行使用”'
            ),
            { exitCode: 3 }
        );
    }
    const password = getPassword(scope, connection.id);
    if (!password) {
        throw new Error('本机没有保存这个连接的密码，请在 DBDraft 里填写');
    }
    return {
        name: connection.name,
        host: connection.host,
        port: connection.port,
        user: connection.user,
        database: connection.database,
        ssl: connection.ssl,
        password,
    };
}

// 执行过的（含只读检查没通过的）都记进项目的执行历史；记录失败不影响命令本身。
async function recorded(request, run, summarize) {
    const started = Date.now();
    const base = {
        sql: request.sql,
        connectionId: request.connection?.id,
        connectionName: request.connection?.name,
        database: request.connection?.database,
    };
    const save = (entry) => {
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
        writeFile: (file, data) => {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, data);
        },
        connectionStatus,
        fetchMetadata: ({ scope, connection, databaseType, query }) =>
            fetchMetadata({
                databaseType,
                connection: cliConnection(scope, connection),
                query,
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
                (result) => ({ rows: result.rows.length })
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
                (result) => ({ rows: result.rows, file: result.file })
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
    });
    process.on('disconnect', () => {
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
