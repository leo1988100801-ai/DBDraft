// Oracle：用 oracledb 的免客户端（Thin）模式，每个会话一条连接，不需要 Instant Client。
// 库名填服务名；地址以“(”开头时当作完整的连接描述符。
const oracledb = require('oracledb');
const { CONNECT_TIMEOUT_MS, QUERY_TIMEOUT_MS } = require('../connection.cjs');
const { manualKind } = require('../write-plan.cjs');

function oracleKind(typeName) {
    const t = String(typeName ?? '').toUpperCase();
    if (
        /^(NUMBER|FLOAT|BINARY_FLOAT|BINARY_DOUBLE|BINARY_INTEGER|PLS_INTEGER)/.test(
            t
        )
    ) {
        return 'number';
    }
    if (t === 'BOOLEAN') return 'bool';
    if (/^(DATE|TIMESTAMP)/.test(t)) return 'time';
    if (/^(RAW|LONG RAW|BLOB|BFILE)$/.test(t)) return 'binary';
    if (t === 'JSON') return 'json';
    return 'text';
}

// 数字按文字取，不丢精度；时间由数据库按会话的格式转成文字，不按本机时区换算；
// 大文本、大二进制直接取值，不返回 LOB 对象。
function fetchTypeHandler(metaData) {
    switch (metaData.dbType) {
        case oracledb.DB_TYPE_NUMBER:
        case oracledb.DB_TYPE_DATE:
        case oracledb.DB_TYPE_TIMESTAMP:
        case oracledb.DB_TYPE_TIMESTAMP_TZ:
        case oracledb.DB_TYPE_TIMESTAMP_LTZ:
        case oracledb.DB_TYPE_INTERVAL_DS:
        case oracledb.DB_TYPE_INTERVAL_YM:
        case oracledb.DB_TYPE_CLOB:
        case oracledb.DB_TYPE_NCLOB:
            return { type: oracledb.STRING };
        case oracledb.DB_TYPE_BLOB:
            return { type: oracledb.BUFFER };
        default:
            return undefined;
    }
}

const SESSION_FORMATS =
    "ALTER SESSION SET NLS_DATE_FORMAT = 'YYYY-MM-DD HH24:MI:SS' NLS_TIMESTAMP_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF' NLS_TIMESTAMP_TZ_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF TZH:TZM' NLS_NUMERIC_CHARACTERS = '.,'";

function connectionConfig(conn) {
    const host = String(conn.host ?? '').trim();
    const connectString = host.startsWith('(')
        ? host
        : `${conn.ssl ? 'tcps://' : ''}${host}:${Number(conn.port) || 1521}/${conn.database || 'FREEPDB1'}`;
    return {
        user: conn.user,
        password: conn.password ?? '',
        connectString,
        connectTimeout: Math.ceil(CONNECT_TIMEOUT_MS / 1000),
        transportConnectTimeout: Math.ceil(CONNECT_TIMEOUT_MS / 1000),
        // 走 SSH 隧道时连的是本机端口，证书上的名字对不上；跳板机的主机密钥已核对。
        ...(conn.ssl && conn.tlsServername ? { sslServerDNMatch: false } : {}),
    };
}

const LOST_CODES = new Set([
    'NJS-500',
    'NJS-501',
    'NJS-003',
    'ORA-03113',
    'ORA-03114',
    'ORA-03135',
]);

function plainError(error) {
    if (!error) return error;
    if (error.errorNum === 1013) {
        return Object.assign(new Error('查询已取消'), { code: 'ECANCEL' });
    }
    if (error.code === 'NJS-503' || error.code === 'NJS-510') {
        const socket =
            /\b(ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|ECONNRESET|EAI_AGAIN)\b/.exec(
                String(error.message)
            );
        if (socket) error.code = socket[1];
    } else if (LOST_CODES.has(error.code)) {
        error.code = 'ECONNRESET';
    }
    if (Number.isInteger(error.offset) && error.offset > 0) {
        error.position = error.offset + 1;
    }
    return error;
}

const toColumns = (metaData) =>
    (metaData ?? []).map((m) => ({
        name: m.name,
        kind: oracleKind(m.dbTypeName),
    }));

const SET_TRANSACTION = /^\s*SET\s+TRANSACTION\b/i;

async function openSession(conn) {
    if (!conn.host) throw new Error('请填写主机地址');
    let connection;
    try {
        connection = await oracledb.getConnection(connectionConfig(conn));
        await connection.execute(SESSION_FORMATS);
    } catch (error) {
        await connection?.close().catch(() => {});
        throw plainError(error);
    }
    let closed = false;
    // SET TRANSACTION 开始的事务里还没有修改时，驱动不一定报告“在事务中”，自己记着。
    let explicitTx = false;
    const inTransaction = () =>
        explicitTx || !!connection.transactionInProgress;
    const alive = () => !closed && connection.isHealthy();

    // 不在事务里的语句执行后立即提交；手动提交时查询标签先执行 SET TRANSACTION。
    const execute = async (sql, options = {}, timeoutMs = QUERY_TIMEOUT_MS) => {
        const startsTx = SET_TRANSACTION.test(sql);
        connection.callTimeout = timeoutMs;
        try {
            const result = await connection.execute(sql, [], {
                outFormat: oracledb.OUT_FORMAT_ARRAY,
                fetchTypeHandler,
                autoCommit: !startsTx && !inTransaction(),
                ...options,
            });
            if (startsTx) explicitTx = true;
            else if (['end', 'implicit'].includes(manualKind(sql, 'oracle'))) {
                explicitTx = false;
            }
            return result;
        } catch (error) {
            throw plainError(error);
        }
    };

    // 只读连接：每条语句放在只读事务里执行，结束后回滚。
    const beginReadOnly = async () => {
        if (!conn.readOnly || inTransaction()) return false;
        await execute('SET TRANSACTION READ ONLY');
        return true;
    };
    const endReadOnly = async (began) => {
        if (!began || !alive()) return;
        explicitTx = false;
        await connection.rollback().catch(() => {});
    };

    return {
        alive,
        inTransaction: async () => alive() && inTransaction(),
        // 发送中断，正在执行的语句以 ORA-01013 结束（转成“查询已取消”）。
        cancel: async () => {
            if (alive()) await connection.breakExecution().catch(() => {});
        },
        // plain：不套只读事务（读执行计划时 PLAN_TABLE 的写入不能放进只读事务）。
        query: async (sql, { plain = false } = {}) => {
            const began = plain ? false : await beginReadOnly();
            try {
                const result = await execute(sql);
                if (result.metaData) {
                    return [
                        {
                            columns: toColumns(result.metaData),
                            rows: result.rows ?? [],
                        },
                    ];
                }
                return [
                    {
                        columns: [],
                        rows: [],
                        ...(result.rowsAffected !== undefined
                            ? { affectedRows: result.rowsAffected }
                            : {}),
                    },
                ];
            } finally {
                await endReadOnly(began);
            }
        },
        command: async (sql) => {
            await execute(sql);
        },
        // 单条语句的游标：按需从服务端取行。PL/SQL 块用 DBMS_SQL.RETURN_RESULT 返回的结果集
        // 显示第一个，其余的计数。不设超时：用户翻页可能很慢。
        openCursor: async (sql) => {
            const began = await beginReadOnly();
            let result;
            try {
                result = await execute(
                    sql,
                    { resultSet: true, fetchArraySize: 1000 },
                    0
                );
            } catch (error) {
                await endReadOnly(began);
                throw error;
            }
            const implicit = result.implicitResults ?? [];
            const resultSet = result.resultSet ?? implicit[0] ?? null;
            const extra = implicit.slice(result.resultSet ? 0 : 1);
            for (const rs of extra) await rs.close().catch(() => {});
            const state = {
                columns: resultSet
                    ? toColumns(result.metaData ?? resultSet.metaData)
                    : [],
                done: !resultSet,
            };
            const finish = async () => {
                if (state.finished) return;
                state.finished = true;
                state.done = true;
                if (resultSet) await resultSet.close().catch(() => {});
                await endReadOnly(began);
            };
            if (!resultSet) await finish();
            return {
                get columns() {
                    return state.columns;
                },
                get affectedRows() {
                    return result.rowsAffected;
                },
                get extraResults() {
                    return extra.length;
                },
                read: async (n) => {
                    if (state.done) return { rows: [], done: true };
                    connection.callTimeout = 0;
                    let rows;
                    try {
                        rows = await resultSet.getRows(n);
                    } catch (error) {
                        await finish();
                        throw plainError(error);
                    }
                    if (rows.length < n) await finish();
                    return { rows, done: state.done };
                },
                close: finish,
            };
        },
        close: async () => {
            if (closed) return;
            closed = true;
            await connection.close().catch(() => {});
        },
    };
}

module.exports = { openSession, oracleKind, connectionConfig, plainError };
