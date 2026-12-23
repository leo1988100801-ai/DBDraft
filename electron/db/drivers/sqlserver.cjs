// SQL Server：用 tedious 直接连接，每个会话一条连接。
// 打包时 tedious 的 Azure 依赖换成替身（azure-stub.cjs），只支持用户名和密码登录。
const { Connection, Request: TdsRequest } = require('tedious');
const { CONNECT_TIMEOUT_MS, QUERY_TIMEOUT_MS } = require('../connection.cjs');

// 缓冲到这么多行时暂停接收，读走一半后继续。
const HIGH_WATER_ROWS = 2000;

const NUMBER_TYPES =
    /^(TinyInt|SmallInt|Int|BigInt|IntN|Float|FloatN|Real|Decimal|DecimalN|Numeric|NumericN|Money|MoneyN|SmallMoney)$/;
const TIME_TYPES =
    /^(Date|Time|DateTime|DateTimeN|DateTime2|DateTimeOffset|SmallDateTime)$/;
const BINARY_TYPES = /^(Binary|VarBinary|Image|UDT)$/;

function sqlserverKind(typeName) {
    const t = String(typeName ?? '');
    if (NUMBER_TYPES.test(t)) return 'number';
    if (/^Bit/.test(t)) return 'bool';
    if (TIME_TYPES.test(t)) return 'time';
    if (BINARY_TYPES.test(t)) return 'binary';
    return 'text';
}

const pad = (n, width = 2) => String(n).padStart(width, '0');

// useUTC 下 tedious 把不带时区的时间按 UTC 解释，取 UTC 各部分就是库里存的值；
// 带时区的 datetimeoffset 换算成了 UTC，按 ISO 格式显示。
function timeText(date, typeName, scale) {
    if (Number.isNaN(date.getTime())) return String(date);
    if (typeName === 'DateTimeOffset') return date.toISOString();
    const day = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
    const digits = typeName === 'SmallDateTime' ? 0 : Math.min(scale ?? 3, 7);
    let clock = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
    if (digits > 0) {
        const fraction =
            pad(date.getUTCMilliseconds(), 3) +
            pad(Math.round((date.nanosecondsDelta ?? 0) * 1e7), 4);
        clock += `.${fraction.slice(0, digits)}`;
    }
    if (typeName === 'Date') return day;
    if (typeName === 'Time') return clock;
    return `${day} ${clock}`;
}

function cellValue(column) {
    const { value, metadata } = column;
    if (value instanceof Date) {
        return timeText(value, metadata?.type?.name, metadata?.scale);
    }
    return value;
}

const toColumns = (metadata) =>
    (metadata ?? []).map((c) => ({
        name: c.colName,
        kind: sqlserverKind(c.type?.name),
    }));

// 实例名写在主机里（主机\实例名）时不指定端口，由 SQL Server Browser 查端口。
function connectionConfig(conn) {
    const [server, instanceName] = String(conn.host ?? '').split('\\');
    return {
        server,
        authentication: {
            type: 'default',
            options: { userName: conn.user, password: conn.password ?? '' },
        },
        options: {
            ...(instanceName
                ? { instanceName }
                : { port: Number(conn.port) || 1433 }),
            database: conn.database || undefined,
            encrypt: !!conn.ssl,
            trustServerCertificate: true,
            connectTimeout: CONNECT_TIMEOUT_MS,
            requestTimeout: 0,
            cancelTimeout: 5000,
            rowCollectionOnRequestCompletion: false,
            useColumnNames: false,
            useUTC: true,
            appName: 'dbdraft',
        },
    };
}

// 网络错误包成 ESOCKET，原始错误码在 cause（可能是多个地址的 AggregateError）里；超时为 ETIMEOUT。
function socketCode(error) {
    for (let e = error?.cause, depth = 0; e && depth < 3; depth += 1) {
        if (e.code) return e.code;
        const inner = e.errors?.find((x) => x?.code);
        if (inner) return inner.code;
        e = e.cause;
    }
    return undefined;
}

function plainError(error) {
    if (!error) return error;
    const cause = socketCode(error);
    if (error.code === 'ESOCKET' && cause) error.code = cause;
    else if (error.code === 'ETIMEOUT') error.code = 'ETIMEDOUT';
    else if (error.number) error.code = String(error.number);
    if (error.code === 'ECANCEL') {
        return Object.assign(new Error('查询已取消'), { code: 'ECANCEL' });
    }
    return error;
}

function connect(conn) {
    return new Promise((resolve, reject) => {
        const connection = new Connection(connectionConfig(conn));
        connection.connect((error) => {
            if (error) {
                connection.close();
                reject(plainError(error));
            } else {
                resolve(connection);
            }
        });
    });
}

const connectionLost = () =>
    Object.assign(new Error('与 SQL Server 的连接已断开'), {
        code: 'ECONNRESET',
    });

async function openSession(conn) {
    if (!conn.host) throw new Error('请填写主机地址');
    const connection = await connect(conn);
    let alive = true;
    let running = null;
    const lost = () => {
        alive = false;
        running?.fail(connectionLost());
    };
    connection.on('error', lost);
    connection.on('end', lost);

    // 执行一个批次。handlers 收列信息、行和每条语句的完成；返回的 Promise 在批次结束时完成。
    const run = (sql, handlers = {}, timeoutMs = 0) =>
        new Promise((resolve, reject) => {
            if (!alive) return reject(connectionLost());
            if (running) {
                return reject(new Error('上一条语句还没有执行完'));
            }
            let settled = false;
            const finish = (error) => {
                if (settled) return;
                settled = true;
                if (running?.request === request) running = null;
                if (error) reject(plainError(error));
                else resolve();
            };
            const request = new TdsRequest(sql, (error) => finish(error));
            if (timeoutMs) request.setTimeout(timeoutMs);
            request.on('columnMetadata', (m) => handlers.columns?.(m));
            request.on('row', (row) => handlers.row?.(row, request));
            // 批次里语句的完成是 done；触发器、存储过程里语句的完成是 doneInProc，
            // 它们的行数不算进语句的影响行数。
            request.on('done', (rowCount) => handlers.done?.(rowCount));
            running = { request, fail: finish };
            connection.execSqlBatch(request);
        });

    const inTransaction = () => connection.transactionDescriptors.length > 1;
    // 只读连接：每条语句放在事务里执行，结束后回滚，语句检查漏掉的写入也会撤销。
    const readOnly = !!conn.readOnly;
    const beginReadOnly = async () => {
        if (readOnly && !inTransaction()) {
            await run('BEGIN TRANSACTION');
            return true;
        }
        return false;
    };
    const endReadOnly = (began) =>
        began && alive
            ? run('IF @@TRANCOUNT > 0 ROLLBACK').catch(() => {})
            : undefined;

    const self = {
        alive: () => alive,
        inTransaction: async () => alive && inTransaction(),
        // 发送取消请求（TDS attention），正在执行的请求以“查询已取消”结束。
        cancel: async () => {
            if (alive && running) connection.cancel();
        },
        // plain：不套只读事务（SHOWPLAN 下语句不执行，套上的 BEGIN 也只会返回计划）。
        // keepSet(columns)：返回假时丢掉这个结果集的行（实际执行并分析时不保留查询结果）。
        query: async (sql, { plain = false, keepSet } = {}) => {
            const sets = [];
            let current = null;
            let keep = true;
            const began = plain ? false : await beginReadOnly();
            try {
                await run(
                    sql,
                    {
                        columns: (metadata) => {
                            if (current) sets.push(current);
                            current = {
                                columns: toColumns(metadata),
                                rows: [],
                            };
                            keep = !keepSet || keepSet(current.columns);
                        },
                        row: (row) => {
                            if (keep) current?.rows.push(row.map(cellValue));
                        },
                        done: (rowCount) => {
                            if (current) {
                                sets.push(current);
                                current = null;
                            } else if (rowCount !== undefined) {
                                sets.push({
                                    columns: [],
                                    rows: [],
                                    affectedRows: rowCount,
                                });
                            }
                        },
                    },
                    QUERY_TIMEOUT_MS
                );
            } finally {
                await endReadOnly(began);
            }
            if (current) sets.push(current);
            return sets.length ? sets : [{ columns: [], rows: [] }];
        },
        command: async (sql) => {
            await run(sql, {}, QUERY_TIMEOUT_MS);
        },
        // 单条语句的游标：只取第一个结果集，后面的结果集（如存储过程返回多个）丢弃并计数。
        // 缓冲满了暂停接收网络数据，不把整个结果读进内存。不设超时：用户翻页可能很慢。
        openCursor: async (sql) => {
            const began = await beginReadOnly();
            const state = {
                columns: null,
                affectedRows: undefined,
                extraResults: 0,
                buffer: [],
                done: false,
                error: null,
                paused: null,
                wake: null,
            };
            const notify = () => {
                const wake = state.wake;
                state.wake = null;
                wake?.();
            };
            const finished = run(sql, {
                columns: (metadata) => {
                    if (state.columns) state.extraResults += 1;
                    else state.columns = toColumns(metadata);
                },
                row: (row, request) => {
                    if (state.extraResults) return;
                    state.buffer.push(row.map(cellValue));
                    if (state.buffer.length >= HIGH_WATER_ROWS) {
                        request.pause();
                        state.paused = request;
                    }
                    notify();
                },
                done: (rowCount) => {
                    if (!state.columns && rowCount !== undefined) {
                        state.affectedRows =
                            (state.affectedRows ?? 0) + rowCount;
                    }
                },
            })
                .catch((error) => {
                    state.error = error;
                })
                .finally(async () => {
                    state.done = true;
                    await endReadOnly(began);
                    notify();
                });
            const resume = () => {
                if (state.paused && state.buffer.length < HIGH_WATER_ROWS / 2) {
                    const request = state.paused;
                    state.paused = null;
                    request.resume();
                }
            };
            const read = async (n) => {
                while (state.buffer.length < n && !state.done) {
                    if (state.paused) {
                        resume();
                        if (state.paused) break;
                    }
                    await new Promise((resolve) => {
                        state.wake = resolve;
                        if (state.done || state.buffer.length >= n) notify();
                    });
                }
                if (state.error && state.buffer.length === 0) {
                    const error = state.error;
                    state.error = null;
                    throw error;
                }
                const rows = state.buffer.splice(0, n);
                resume();
                return {
                    rows,
                    done: state.done && state.buffer.length === 0,
                };
            };
            return {
                get columns() {
                    return state.columns ?? [];
                },
                get affectedRows() {
                    return state.affectedRows;
                },
                get extraResults() {
                    return state.extraResults;
                },
                read,
                close: async () => {
                    if (state.done) return;
                    state.buffer = [];
                    if (state.paused) {
                        state.paused.resume();
                        state.paused = null;
                    }
                    connection.cancel();
                    await finished;
                },
            };
        },
        close: async () => {
            if (!alive) return;
            await new Promise((resolve) => {
                connection.once('end', resolve);
                connection.close();
                setTimeout(resolve, 3000).unref();
            });
            alive = false;
        },
    };
    return self;
}

module.exports = { openSession, sqlserverKind, timeText, connectionConfig };
