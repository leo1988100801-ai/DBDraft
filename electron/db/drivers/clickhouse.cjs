const { randomUUID } = require('node:crypto');
const https = require('node:https');
const { createClient, ClickHouseLogLevel } = require('@clickhouse/client');
const { QUERY_TIMEOUT_MS } = require('../connection.cjs');
const { clickhouseKind } = require('../convert.cjs');
const { firstKeyword } = require('../sql-split.cjs');

// ClickHouse 的 HTTP 接口不接受末尾的分号。
const stripTrailingSemicolon = (sql) => sql.trim().replace(/;\s*$/, '');

// 客户端会在查询末尾追加输出格式，只有返回行的语句能这样做，其余语句走 command。
const ROW_KEYWORDS = new Set([
    'SELECT',
    'WITH',
    'SHOW',
    'DESCRIBE',
    'DESC',
    'EXPLAIN',
    'EXISTS',
]);

// 64 位整数和小数在 JSON 里加引号，避免超出 JS 数字精度。
const PRECISE_JSON = {
    output_format_json_quote_64bit_integers: 1,
    output_format_json_quote_decimals: 1,
};

// ClickHouse 走 HTTP，没有长连接；需要保留会话变量时带上会话编号，
// 服务端按编号保留会话，空闲超过 session_timeout 秒后丢弃。
// 比本地的 30 分钟空闲释放长一些：服务端先丢弃时，下一条查询会悄悄开新会话，会话变量就没了。
const SESSION_TIMEOUT_S = 1800 + 300;
const KILL_TIMEOUT_MS = 10000;

// 走 SSH 隧道时连的是本机端口，证书按数据库的真实地址核对。
const clientConfig = (conn) => ({
    url: `${conn.ssl ? 'https' : 'http'}://${conn.host}:${conn.port || (conn.ssl ? 8443 : 8123)}`,
    ...(conn.ssl && conn.tlsServername
        ? {
              http_agent: new https.Agent({
                  keepAlive: true,
                  servername: conn.tlsServername,
              }),
          }
        : {}),
    username: conn.user || 'default',
    password: conn.password || '',
    database: conn.database || 'default',
    request_timeout: QUERY_TIMEOUT_MS,
    application: 'dbdraft',
    log: { level: ClickHouseLogLevel.OFF },
});

// 中断请求后服务端默认还会把查询跑完，要按查询编号让服务端停下。
// 带会话编号的客户端同一时间只能执行一条，所以用不带会话的临时客户端；
// 等服务端真正停下再返回，否则同一会话的下一条查询会因会话被占用而失败。
async function killQuery(conn, queryId) {
    const killer = createClient({
        ...clientConfig(conn),
        request_timeout: KILL_TIMEOUT_MS,
    });
    try {
        await killer.command({
            query: 'KILL QUERY WHERE query_id = {id:String} SYNC',
            query_params: { id: queryId },
        });
    } finally {
        await killer.close().catch(() => {});
    }
}

async function openSession(conn, { keep = false } = {}) {
    const settings = {
        ...(keep ? { session_timeout: SESSION_TIMEOUT_S } : {}),
        // readonly = 2：只能读数据，可以改普通设置，但不能改 readonly 本身，
        // 所以 SETTINGS readonly = 0 这类写法会被服务端拒绝。取 1 时连输出格式的设置都不能带。
        ...(conn.readOnly ? { readonly: 2 } : {}),
    };
    const client = createClient({
        ...clientConfig(conn),
        ...(keep ? { session_id: randomUUID() } : {}),
        clickhouse_settings: settings,
    });

    // 当前在服务端执行或还没读完的查询。
    let running = null;
    const start = (queryId) => {
        running = { queryId, controller: new AbortController() };
        return running;
    };
    const finish = (run) => {
        if (running === run) running = null;
    };
    const cancel = async () => {
        const run = running;
        if (!run) return;
        running = null;
        run.controller.abort();
        await killQuery(conn, run.queryId);
    };

    async function openRowCursor(sql, queryId) {
        const run = start(queryId);
        let resultSet;
        try {
            resultSet = await client.query({
                query: stripTrailingSemicolon(sql),
                format: 'JSONCompactEachRowWithNamesAndTypes',
                query_id: queryId,
                clickhouse_settings: PRECISE_JSON,
                abort_signal: run.controller.signal,
            });
        } catch (error) {
            finish(run);
            throw error;
        }
        const iterator = resultSet.stream()[Symbol.asyncIterator]();
        const state = { columns: [], done: false, header: null };
        const pending = [];
        const pull = async (n) => {
            while (pending.length < n && !state.done) {
                const next = await iterator.next();
                // 中断请求后流会悄悄结束，不能当成读完了。
                if (run.controller.signal.aborted) {
                    state.done = true;
                    throw new Error('查询已取消');
                }
                if (next.done) {
                    state.done = true;
                    finish(run);
                } else {
                    for (const row of next.value) pending.push(row.json());
                }
            }
        };
        return {
            get columns() {
                return state.columns;
            },
            affectedRows: undefined,
            read: async (n) => {
                if (!state.header) {
                    await pull(2);
                    const [names = [], typeNames = []] = pending.splice(0, 2);
                    state.header = true;
                    state.columns = names.map((name, i) => ({
                        name,
                        kind: clickhouseKind(typeNames[i]),
                    }));
                }
                await pull(n);
                const rows = pending.splice(0, n);
                return { rows, done: state.done && pending.length === 0 };
            },
            close: async () => {
                const unfinished = !state.done;
                state.done = true;
                pending.length = 0;
                resultSet.close();
                if (unfinished && running === run) {
                    finish(run);
                    await killQuery(conn, queryId).catch(() => {});
                }
            },
        };
    }

    async function openCommandCursor(sql, queryId) {
        const run = start(queryId);
        const result = await client
            .command({
                query: stripTrailingSemicolon(sql),
                query_id: queryId,
                abort_signal: run.controller.signal,
            })
            .finally(() => finish(run));
        const written = Number(result?.summary?.written_rows);
        return {
            columns: [],
            affectedRows: Number.isFinite(written) ? written : undefined,
            read: async () => ({ rows: [], done: true }),
            close: async () => {},
        };
    }

    return {
        alive: () => true,
        inTransaction: async () => false,
        cancel,
        query: async (sql) => {
            const resultSet = await client.query({
                query: stripTrailingSemicolon(sql),
                format: 'JSONCompactEachRowWithNames',
            });
            const [names = [], ...rows] = await resultSet.json();
            return [{ columns: names.map((name) => ({ name })), rows }];
        },
        command: async (sql) => {
            await client.command({ query: stripTrailingSemicolon(sql) });
        },
        openCursor: (sql, { queryId = randomUUID() } = {}) =>
            ROW_KEYWORDS.has(firstKeyword(sql, 'clickhouse'))
                ? openRowCursor(sql, queryId)
                : openCommandCursor(sql, queryId),
        close: () => client.close().catch(() => {}),
    };
}

module.exports = { openSession };
