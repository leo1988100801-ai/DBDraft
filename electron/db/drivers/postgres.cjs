const { Client, types } = require('pg');
const Cursor = require('pg-cursor');
const { CONNECT_TIMEOUT_MS, QUERY_TIMEOUT_MS } = require('../connection.cjs');
const { pgKind } = require('../convert.cjs');

// 日期、时间、时间间隔（含数组）按数据库原样的文字返回：
// 不按本机时区换算，也不丢微秒。大整数和 numeric 本来就是文字。
const RAW_OIDS = new Set([
    1082, 1083, 1114, 1184, 1186, 1266, 1182, 1183, 1115, 1185, 1187, 1270,
]);
const typeParsers = {
    getTypeParser: (oid, format) =>
        RAW_OIDS.has(oid) ? (value) => value : types.getTypeParser(oid, format),
};

const toColumns = (fields) =>
    (fields ?? []).map((f) => ({ name: f.name, kind: pgKind(f.dataTypeID) }));

// 多条语句时 pg 返回结果数组，单条时返回一个结果；统一成结果集数组。
function toResultSets(result) {
    const list = Array.isArray(result) ? result : [result];
    return list.map((r) => ({
        columns: toColumns(r.fields),
        rows: r.rows ?? [],
        affectedRows: r.rowCount ?? undefined,
    }));
}

const clientConfig = (conn) => ({
    host: conn.host,
    port: conn.port || 5432,
    user: conn.user,
    password: conn.password,
    database: conn.database || 'postgres',
    ssl: conn.ssl ? { rejectUnauthorized: false } : undefined,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    application_name: 'dbdraft',
});

const CLOSE_WAIT_MS = 3000;

const CANCEL_ROUNDS = 3;
const CANCEL_PARALLEL = 3;

// 另开一条临时连接取消会话上正在执行的语句，返回第一行第一列。
async function cancelOn(conn, sql, params) {
    const killer = new Client(clientConfig(conn));
    killer.on('error', () => {});
    await killer.connect();
    try {
        const result = await killer.query({
            text: sql,
            values: params,
            rowMode: 'array',
        });
        return result.rows?.[0]?.[0];
    } finally {
        await killer.end().catch(() => {});
    }
}

// 代理后面有多个节点时，新连接可能落到别的节点，那里找不到这个进程（返回 false）。
// 每轮同时开几条连接去取消，有一条落到对的节点就行。
async function cancelBackend(conn, pid, stillRunning) {
    const attempt = () =>
        cancelOn(conn, 'SELECT pg_cancel_backend($1)', [pid]).catch(
            () => false
        );
    for (let round = 0; round < CANCEL_ROUNDS && stillRunning(); round++) {
        const results = await Promise.all(
            Array.from({ length: CANCEL_PARALLEL }, attempt)
        );
        if (results.includes(true)) return;
    }
}

// 协议层的取消请求：凭进程号和密钥，由代理转给会话所在的后端。不等结果。
function cancelRequest(conn, client) {
    if (!client.activeQuery) return;
    const killer = new Client(clientConfig(conn));
    killer.connection.on('error', () => {});
    killer.cancel(client, client.activeQuery);
    setTimeout(() => killer.connection.stream.destroy(), CLOSE_WAIT_MS).unref();
}

const connectionLost = () => {
    const error = new Error('Connection terminated');
    error.code = 'ECONNRESET';
    return error;
};

async function openSession(conn, { databaseType } = {}) {
    const client = new Client({
        ...clientConfig(conn),
        statement_timeout: QUERY_TIMEOUT_MS,
        types: typeParsers,
    });
    // 没有监听时，空闲连接被服务端断开会触发未处理的错误事件，让主进程崩溃。
    let alive = true;
    // 连接断开时 pg-cursor 不会回调等待中的读取，要自己让它们失败，否则执行永远不返回。
    const pending = new Set();
    const lost = () => {
        alive = false;
        for (const reject of pending) reject(connectionLost());
        pending.clear();
    };
    client.on('error', lost);
    client.on('end', lost);
    await client.connect();
    // 只读连接：会话里的事务默认只读，函数里藏的写操作、nextval 等也会失败。
    // 改回可写的 SET、BEGIN READ WRITE 会被语句检查拦下。
    // CockroachDB 没有 pg_cancel_backend，按会话编号取消。
    // 其他按 pg_backend_pid() 取消：经过代理时握手里的进程号可能是代理自己的。
    const cockroach = databaseType === 'cockroachdb';
    const setup = [
        conn.readOnly ? 'SET default_transaction_read_only = on' : null,
        cockroach ? 'SHOW session_id' : 'SELECT pg_backend_pid()',
    ].filter(Boolean);
    const sets = toResultSets(
        await client.query({ text: setup.join(';\n'), rowMode: 'array' })
    );
    const backendId = sets[sets.length - 1].rows[0]?.[0];
    // 只读事务的回滚不等完成，查事务状态前要先等它。
    let pendingRollback = Promise.resolve();
    return {
        alive: () => alive,
        inTransaction: async () => {
            await pendingRollback;
            return client.getTransactionStatus() !== 'I';
        },
        // 事务里有语句出错后只能回滚，COMMIT 也会变成回滚。
        transactionFailed: () => client.getTransactionStatus() === 'E',
        cancel: async () => {
            if (cockroach) {
                return cancelOn(
                    conn,
                    'CANCEL QUERIES (SELECT query_id FROM [SHOW CLUSTER QUERIES] WHERE session_id = $1)',
                    [backendId]
                );
            }
            cancelRequest(conn, client);
            await cancelBackend(
                conn,
                backendId,
                () => alive && !!client.activeQuery
            );
        },
        query: async (sql) =>
            toResultSets(await client.query({ text: sql, rowMode: 'array' })),
        command: async (sql) => {
            await client.query(sql);
        },
        // 单条语句的游标：每次 read(n) 取最多 n 行，读完后 done 为真。
        // 只读连接上每条语句单独放在只读事务里：SELECT set_config(...) 能把会话默认值改成可写，
        // 但改不了已经开始的只读事务。读完或关闭时回滚。
        openCursor: async (sql) => {
            const readOnlyTx = !!conn.readOnly;
            if (readOnlyTx) await client.query('BEGIN READ ONLY');
            let txOpen = readOnlyTx;
            // 不等回滚完成：同一连接上的下一条语句一定排在它后面，省掉一次往返。
            const endTx = () => {
                if (!txOpen) return;
                txOpen = false;
                pendingRollback = client.query('ROLLBACK').catch(() => {});
            };
            const cursor = client.query(
                new Cursor(sql, null, { rowMode: 'array', types: typeParsers })
            );
            const state = { columns: [], affectedRows: undefined, done: false };
            return {
                get columns() {
                    return state.columns;
                },
                get affectedRows() {
                    return state.affectedRows;
                },
                read: async (n) => {
                    const batch = await new Promise((resolve, reject) => {
                        if (!alive) return reject(connectionLost());
                        pending.add(reject);
                        cursor.read(n, (error, rows, result) => {
                            pending.delete(reject);
                            if (error) return reject(error);
                            if (result?.fields?.length) {
                                state.columns = toColumns(result.fields);
                            }
                            state.done = cursor.state === 'done';
                            if (state.done && !result?.fields?.length) {
                                state.affectedRows =
                                    result?.rowCount ?? undefined;
                            }
                            resolve({ rows, done: state.done });
                        });
                    }).catch((error) => {
                        endTx();
                        throw error;
                    });
                    if (batch.done) endTx();
                    return batch;
                },
                // 连接断开后 pg-cursor 的 close 不会回调，不能等。
                close: async () => {
                    if (alive) {
                        let stop = () => {};
                        const lostWait = new Promise((resolve) => {
                            stop = resolve;
                            pending.add(resolve);
                        });
                        await Promise.race([
                            cursor.close().catch(() => {}),
                            lostWait,
                        ]);
                        pending.delete(stop);
                    }
                    endTx();
                },
            };
        },
        // 语句还在执行时 end() 要等服务端回应，超时就直接断开。
        close: async () => {
            const ended = client.end().catch(() => {});
            const timer = new Promise((resolve) =>
                setTimeout(resolve, CLOSE_WAIT_MS, 'timeout').unref()
            );
            if ((await Promise.race([ended, timer])) === 'timeout') {
                client.connection.stream.destroy();
            }
            lost();
        },
    };
}

module.exports = { openSession, toResultSets };
