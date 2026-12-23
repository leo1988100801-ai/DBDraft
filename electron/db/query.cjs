// 查询标签的执行：脚本按分号拆成单条语句依次执行；每条先取一批结果，
// 最后一条的游标留在会话上，界面滚动时再取下一批，读到上限为止。
const { randomUUID } = require('node:crypto');
const {
    runInTab,
    withTabSession,
    cancelTab,
    isDisconnect,
    hasTabSession,
    tabTransactionOpen,
} = require('./sessions.cjs');
const { splitStatements } = require('./sql-split.cjs');
const { manualKind, implicitCommitAt, BEGIN } = require('./write-plan.cjs');
const { convertRows } = require('./convert.cjs');
const { assertReadOnly } = require('./readonly.cjs');
const { appendLog } = require('../exec-log.cjs');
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

// 会话当前的事务状态，记在会话上供关闭窗口、空闲释放时检查。
async function transactionOf(session) {
    const open =
        !session.forcedClose &&
        session.alive() &&
        !!(await session.inTransaction?.().catch(() => false));
    session.txOpen = open;
    return open && session.transactionFailed?.()
        ? { open, failed: true }
        : { open };
}

// 手动提交：数据库支持事务且连接可写时，写语句执行前自动开始事务。
const manualBegin = ({ manualCommit, databaseType, connection }) =>
    manualCommit && !connection?.readOnly ? BEGIN[databaseType] : undefined;

// 执行日志里的事务：事务开始时给会话一个编号，事务里的语句、提交、回滚和丢失都记这个编号，
// 查看日志时按编号给出事务的最终状态。
async function txTag(session, statement, failedBefore) {
    const id = session.txLogId;
    if (session.forcedClose || !session.alive()) {
        return id ? { id, state: 'rolledBack' } : { state: 'auto' };
    }
    const open = !!(await session.inTransaction?.().catch(() => false));
    session.txOpen = open;
    if (open) {
        session.txLogId = id ?? randomUUID();
        return { id: session.txLogId, state: 'open' };
    }
    session.txLogId = undefined;
    if (!id) return { state: 'auto' };
    const rolledBack =
        failedBefore || /^\s*(rollback|abort)\b/i.test(statement);
    return { id, state: rolledBack ? 'rolledBack' : 'committed' };
}

// 会话被释放时事务还没结束：记一条回滚（数据库在断开时回滚）。
function watchLostTransaction(session, context) {
    session.logContext = context;
    session.onTransactionLost = (reason) => {
        const id = session.txLogId;
        if (!id) return;
        appendLog({
            ...session.logContext,
            action: 'rollback',
            reason: reason ? `事务未提交，${reason}` : '事务未提交',
            tx: { id, state: 'rolledBack' },
        });
    };
}

const messageOf = (error) => error?.message ?? String(error);

async function executeQuery({ sql, manualCommit = false, log, ...tab }) {
    const context = log
        ? {
              ...log,
              source: log.source ?? 'user',
              databaseType: tab.databaseType,
          }
        : null;
    let logged = 0;
    const record = (fields) => {
        if (!context) return;
        logged += 1;
        appendLog({ ...context, action: log.action ?? 'query', ...fields });
    };
    try {
        return await runQuery({ sql, manualCommit, tab, context, record });
    } catch (error) {
        if (logged === 0) record({ sql, ok: false, error: messageOf(error) });
        throw error;
    }
}

async function runQuery({ sql, manualCommit, tab, context, record }) {
    const statements = splitStatements(sql, tab.databaseType);
    if (statements.length === 0) throw new Error('没有要执行的语句');
    if (tab.connection?.readOnly) assertReadOnly(statements, tab.databaseType);
    const begin = manualBegin({ manualCommit, ...tab });
    return runInTab(tab, async (session) => {
        await closeActive(session);
        if (context) watchLostTransaction(session, context);
        const queryId = randomUUID();
        const results = [];
        for (const [index, statement] of statements.entries()) {
            if (session.cancelRequested) break;
            const started = Date.now();
            const last = index === statements.length - 1;
            const failedBefore = !!session.transactionFailed?.();
            let cursor;
            try {
                if (
                    begin &&
                    manualKind(statement, tab.databaseType) === 'tx' &&
                    !(await session.inTransaction())
                ) {
                    await session.command(begin);
                }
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
                    if (cursor.extraResults) {
                        result.extraResults = cursor.extraResults;
                    }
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
                if (context) {
                    record({
                        at: started,
                        sql: statement,
                        ms: result.ms,
                        rows: result.affectedRows,
                        tx: await txTag(session, statement, failedBefore),
                    });
                }
            } catch (error) {
                if (cursor) await cursor.close().catch(() => {});
                const cancelled = session.cancelRequested;
                const message = session.forcedClose
                    ? FORCED_MESSAGE
                    : cancelled
                      ? '查询已取消'
                      : messageOf(error);
                if (context) {
                    const lost = isDisconnect(error) && !cancelled;
                    record({
                        at: started,
                        sql: statement,
                        ms: Date.now() - started,
                        ok: false,
                        error: message,
                        tx: lost
                            ? session.txLogId
                                ? { id: session.txLogId, state: 'rolledBack' }
                                : { state: 'auto' }
                            : await txTag(session, statement, failedBefore),
                    });
                }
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
                    error: message,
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
            transaction: await transactionOf(session),
            ...(reconnected ? { reconnected } : {}),
        };
    });
}

// 提交或回滚标签上的事务。会话已经不在时没有可提交的内容。
async function endTransaction({ owner, tabId, action }) {
    if (!hasTabSession(owner, tabId)) {
        return { transaction: { open: false }, lost: true };
    }
    return withTabSession({ owner, tabId }, async (session) => {
        if (action === 'commit' && session.transactionFailed?.()) {
            throw new Error('事务里有语句出错，只能回滚');
        }
        await closeActive(session);
        const sql = action === 'commit' ? 'COMMIT' : 'ROLLBACK';
        const started = Date.now();
        let error;
        try {
            await session.command(sql);
        } catch (caught) {
            if (isDisconnect(caught)) throw caught;
            // 提交时才报错（如延迟检查的约束）：事务已经结束，返回实际状态。
            error = messageOf(caught);
        }
        const transaction = await transactionOf(session);
        const id = session.txLogId;
        if (!transaction.open) session.txLogId = undefined;
        if (session.logContext) {
            appendLog({
                ...session.logContext,
                action,
                at: started,
                sql,
                ms: Date.now() - started,
                ok: !error,
                error,
                ...(id
                    ? {
                          tx: {
                              id,
                              state: transaction.open
                                  ? 'open'
                                  : action === 'commit' && !error
                                    ? 'committed'
                                    : 'rolledBack',
                          },
                      }
                    : {}),
            });
        }
        return error ? { transaction, error } : { transaction };
    });
}

/** 手动提交时，这次要执行的语句里会先提交前面修改的 DDL（MySQL、MariaDB）。 */
function implicitCommitCheck({ owner, tabId, databaseType, sql }) {
    const statements = splitStatements(String(sql ?? ''), databaseType);
    const index = implicitCommitAt(
        statements,
        databaseType,
        tabTransactionOpen(owner, tabId)
    );
    return index < 0 ? null : { index, statement: statements[index] };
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
        const extraResults = batch.done ? active.cursor.extraResults : 0;
        if (batch.done || limited) await closeActive(session);
        return {
            rows: convertRows(batch.rows),
            fetched: active.fetched,
            done: batch.done || limited,
            limited,
            ...(extraResults ? { extraResults } : {}),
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
    endTransaction,
    implicitCommitCheck,
    errorOffset,
    FORCED_MESSAGE,
    BATCH_ROWS,
    MAX_ROWS,
};
