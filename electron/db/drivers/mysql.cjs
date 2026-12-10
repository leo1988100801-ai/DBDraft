const mysql = require('mysql2/promise');
const {
    CONNECT_TIMEOUT_MS,
    QUERY_TIMEOUT_MS,
    MAX_RESULT_ROWS,
} = require('../connection.cjs');
const { mysqlKind } = require('../convert.cjs');

const SERVER_STATUS_IN_TRANS = 1;

const toColumns = (fields) =>
    (fields ?? []).map((f) => ({ name: f.name, kind: mysqlKind(f) }));

function toResultSet(rows, fields) {
    if (!Array.isArray(rows)) {
        return { columns: [], rows: [], affectedRows: rows?.affectedRows };
    }
    return { columns: toColumns(fields), rows };
}

// 开启多语句后，多条语句时每条一个结果，对应的字段列表也是数组（不返回行的语句为空）。
function toResultSets(rows, fields) {
    const multi =
        Array.isArray(fields) &&
        fields.length > 0 &&
        (fields[0] === undefined || Array.isArray(fields[0]));
    if (!multi) return [toResultSet(rows, fields)];
    return rows.map((r, i) => toResultSet(r, fields[i]));
}

const connectionConfig = (conn) => ({
    host: conn.host,
    port: conn.port || 3306,
    user: conn.user,
    password: conn.password,
    database: conn.database,
    ssl: conn.ssl ? { rejectUnauthorized: false } : undefined,
    connectTimeout: CONNECT_TIMEOUT_MS,
});

// 另开一条临时连接，让服务端停下会话上正在执行的语句。
async function killQuery(conn, threadId) {
    const killer = await mysql.createConnection(connectionConfig(conn));
    killer.on('error', () => {});
    try {
        await killer.query('KILL QUERY ?', [threadId]);
    } finally {
        await killer.end().catch(() => {});
    }
}

async function openSession(conn, { keep = false } = {}) {
    if (!conn.database) throw new Error('MySQL / MariaDB 需要填写数据库名');
    const connection = await mysql.createConnection({
        ...connectionConfig(conn),
        multipleStatements: true,
        // 大整数、小数、日期都按文字返回，不丢精度、不按本机时区换算。
        supportBigNumbers: true,
        bigNumberStrings: true,
        dateStrings: true,
    });
    let alive = true;
    let current = null;
    connection.on('error', () => {
        alive = false;
    });
    connection.on('end', () => {
        alive = false;
    });
    try {
        // 查询标签里没写 LIMIT 的 SELECT 由服务端限制行数，不改写用户的语句；
        // 这个限制不影响子查询、INSERT ... SELECT 和 CREATE TABLE ... SELECT。
        if (keep) {
            await connection.query('SET SESSION sql_select_limit = ?', [
                MAX_RESULT_ROWS + 1,
            ]);
        }
        // 会话只读挡得住增删改，挡不住 DDL（MySQL 执行 DDL 前会隐式提交），DDL 靠语句检查拦截。
        if (conn.readOnly) {
            await connection.query('SET SESSION TRANSACTION READ ONLY');
        }
    } catch (error) {
        connection.destroy();
        throw error;
    }
    const cancel = () => killQuery(conn, connection.threadId);
    return {
        alive: () => alive,
        // 服务端每次回应都带状态位，第 1 位表示在事务中。
        inTransaction: async () =>
            (connection.connection.serverStatus & SERVER_STATUS_IN_TRANS) !== 0,
        cancel,
        query: async (sql) => {
            const [rows, fields] = await connection.query({
                sql,
                timeout: QUERY_TIMEOUT_MS,
                rowsAsArray: true,
            });
            return toResultSets(rows, fields);
        },
        command: async (sql) => {
            await connection.query({ sql, timeout: QUERY_TIMEOUT_MS });
        },
        // 单条语句的游标。流的缓冲满了会暂停读取网络数据，所以不会把整个结果读进内存。
        // 不设查询超时：用户翻页可能很慢，超时会把正在读的结果掐断。
        openCursor: async (sql) => {
            const query = connection.connection.query({
                sql,
                rowsAsArray: true,
            });
            const state = { columns: [], affectedRows: undefined, done: false };
            current = state;
            query.on('fields', (fields) => {
                state.columns = toColumns(fields);
            });
            const iterator = query
                .stream({ highWaterMark: 1000 })
                [Symbol.asyncIterator]();
            const read = async (n) => {
                const rows = [];
                while (rows.length < n && !state.done) {
                    const next = await iterator.next();
                    if (next.done) {
                        state.done = true;
                    } else if (Array.isArray(next.value)) {
                        rows.push(next.value);
                    } else if (typeof next.value?.affectedRows === 'number') {
                        state.affectedRows = next.value.affectedRows;
                    }
                }
                return { rows, done: state.done };
            };
            return {
                get columns() {
                    return state.columns;
                },
                get affectedRows() {
                    return state.affectedRows;
                },
                read,
                // MySQL 协议不能中途丢弃结果，只能把剩下的读完；先让服务端停下，剩下的就很少了。
                close: async () => {
                    if (!state.done) await cancel().catch(() => {});
                    while (!state.done) {
                        await read(10000).catch(() => {
                            state.done = true;
                        });
                    }
                },
            };
        },
        // 还有没读完的结果时正常关闭会等它读完，直接断开。
        close: async () => {
            if (current && !current.done) {
                connection.destroy();
                return;
            }
            await connection.end().catch(() => {});
        },
    };
}

module.exports = { openSession, toResultSets };
