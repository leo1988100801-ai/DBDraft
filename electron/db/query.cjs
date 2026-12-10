// 查询标签的执行：脚本按分号拆成单条语句依次执行；每条先取一批结果，
// 最后一条的游标留在会话上，界面滚动时再取下一批，读到上限为止。
const { randomUUID } = require('node:crypto');
const {
    runInTab,
    withTabSession,
    cancelTab,
    isDisconnect,
} = require('./sessions.cjs');
const { splitStatements } = require('./sql-split.cjs');
const { convertRows } = require('./convert.cjs');
const { assertReadOnly } = require('./readonly.cjs');
const {
    MAX_RESULT_ROWS: MAX_ROWS,
    isAuthFailure,
    explainAuthError,
} = require('./connection.cjs');

const FORCED_MESSAGE =
    '查询没有及时停下，已强制断开连接，未提交的事务已丢失。再执行一次会自动重连。';
const BATCH_ROWS = 1000;

// 出错位置（语句内从 0 开始的字符偏移），供编辑器标出；数据库没给时返回 undefined。
function errorOffset(error, statement) {
    const position = Number(error?.position);
    if (Number.isInteger(position) && position > 0) return position - 1;
    const message = String(error?.message ?? '');
    const ch = /failed at position (\d+)/.exec(message);
    if (ch) return Number(ch[1]) - 1;
    const my = /near '([\s\S]*)' at line (\d+)\s*$/.exec(message);
    if (my) {
        const lines = statement.split('\n');
        const line = Math.min(Number(my[2]), lines.length) - 1;
        const lineStart = lines
            .slice(0, line)
            .reduce((sum, l) => sum + l.length + 1, 0);
        const near = my[1] ? statement.indexOf(my[1], lineStart) : -1;
        return near >= 0 ? near : lineStart;
    }
    return undefined;
}

async function closeActive(session) {
    const active = session.active;
    session.active = null;
    if (active) await active.cursor.close();
}

async function executeQuery({ sql, ...tab }) {
    const statements = splitStatements(sql, tab.databaseType);
    if (statements.length === 0) throw new Error('没有要执行的语句');
    if (tab.connection?.readOnly) assertReadOnly(statements, tab.databaseType);
    return runInTab(tab, async (session) => {
        await closeActive(session);
        const queryId = randomUUID();
        const results = [];
        for (const [index, statement] of statements.entries()) {
            if (session.cancelRequested) break;
            const started = Date.now();
            const last = index === statements.length - 1;
            let cursor;
            try {
                cursor = await session.openCursor(statement, {
                    queryId: `${queryId}-${index}`,
                });
                const first = await cursor.read(BATCH_ROWS);
                const result = {
                    index,
                    statement,
                    columns: cursor.columns,
                    rows: convertRows(first.rows),
                    fetched: first.rows.length,
                    done: first.done,
                    limited: false,
                    affectedRows: cursor.affectedRows,
                    ms: Date.now() - started,
                };
                if (first.done) {
                    await cursor.close();
                } else if (!last) {
                    // 脚本中间语句的结果只保留第一批。
                    await cursor.close();
                    result.done = true;
                    result.truncated = true;
                } else {
                    session.active = {
                        queryId,
                        cursor,
                        fetched: result.fetched,
                    };
                }
                results.push(result);
            } catch (error) {
                if (cursor) await cursor.close().catch(() => {});
                const cancelled = session.cancelRequested;
                if (isDisconnect(error) && !cancelled) throw error;
                // ClickHouse 走 HTTP，密码不对要到第一条语句才报出来。
                if (isAuthFailure(error)) throw explainAuthError(error);
                const offset =
                    cancelled || session.forcedClose
                        ? undefined
                        : errorOffset(error, statement);
                results.push({
                    index,
                    statement,
                    ...(offset === undefined ? {} : { errorOffset: offset }),
                    error: session.forcedClose
                        ? FORCED_MESSAGE
                        : cancelled
                          ? '查询已取消'
                          : (error?.message ?? String(error)),
                    cancelled,
                    ms: Date.now() - started,
                });
                break;
            }
        }
        const reconnected = !!session.reconnected;
        session.reconnected = false;
        return {
            queryId,
            statementCount: statements.length,
            results,
            ...(reconnected ? { reconnected } : {}),
        };
    });
}

// 取最后一条语句的下一批结果。
async function fetchMore({ owner, tabId, queryId }) {
    return withTabSession({ owner, tabId }, async (session) => {
        const active = session.active;
        if (!active || active.queryId !== queryId) {
            throw new Error('结果已失效，请重新执行');
        }
        const want = Math.min(BATCH_ROWS, MAX_ROWS - active.fetched);
        let batch;
        try {
            batch = await active.cursor.read(want);
        } catch (error) {
            await closeActive(session).catch(() => {});
            if (session.forcedClose) throw new Error(FORCED_MESSAGE);
            if (session.cancelRequested) throw new Error('查询已取消');
            throw error;
        }
        active.fetched += batch.rows.length;
        const limited = !batch.done && active.fetched >= MAX_ROWS;
        if (batch.done || limited) await closeActive(session);
        return {
            rows: convertRows(batch.rows),
            fetched: active.fetched,
            done: batch.done || limited,
            limited,
        };
    });
}

// 用户关掉结果或离开标签时释放游标，会话本身保留。
async function closeResult({ owner, tabId, queryId }) {
    return withTabSession({ owner, tabId }, async (session) => {
        if (session.active?.queryId === queryId) await closeActive(session);
    }).catch(() => {});
}

// 取消标签上正在执行的语句；没有在执行时关闭还开着的结果。
async function cancelQuery({ owner, tabId }) {
    const status = await cancelTab(owner, tabId);
    if (status === 'idle') {
        await withTabSession({ owner, tabId }, closeActive).catch(() => {});
    }
    return { status };
}

module.exports = {
    executeQuery,
    fetchMore,
    closeResult,
    cancelQuery,
    closeActive,
    errorOffset,
    FORCED_MESSAGE,
    BATCH_ROWS,
    MAX_ROWS,
};
