// 写入执行器：AI 写入卡片、同步到数据库等所有写入都走这里。按执行方案分组执行，
// 能放进事务的放进事务，出错或取消时回滚当前事务；用单独的会话，执行完就关闭。
const { randomUUID } = require('node:crypto');
const {
    runInTab,
    cancelTab,
    closeTab,
    isDisconnect,
} = require('./sessions.cjs');
const { explainQuery } = require('./explain.cjs');
const { convertRows } = require('./convert.cjs');
const { explainAuthError } = require('./connection.cjs');
const { planWrite, BEGIN } = require('./write-plan.cjs');
const { appendLog } = require('../exec-log.cjs');

const ESTIMATE_TIMEOUT_MS = 5000;
const MAX_ESTIMATES = 20;
const DISPLAY_ROWS = 200;

const DISCONNECTED =
    '与数据库的连接已断开：没有提交的事务会由数据库自动回滚，已经提交的步骤保持生效。没有自动重试，请核对数据后再决定是否重新执行。';

// 执行计划里第一个带估算行数的步骤（PostgreSQL 的 ModifyTable 自身是 0 行）。
function planRows(node) {
    let n = node;
    while (n && !(n.rows > 0) && n.children?.length) [n] = n.children;
    return n?.rows;
}

/** 估算每条 UPDATE、DELETE、INSERT 的影响行数，取不到的不填。用只读的临时会话。 */
async function estimateWrite({
    owner,
    databaseType,
    connection,
    plan,
    timeoutMs = ESTIMATE_TIMEOUT_MS,
}) {
    const out = {};
    const wanted = plan.statements
        .filter((s) => s.kind === 'dml')
        .slice(0, MAX_ESTIMATES);
    const counts = [];
    for (const s of wanted) {
        if (s.estimate?.rows !== undefined)
            out[s.index] = { rows: s.estimate.rows, source: 'values' };
        else if (s.estimate?.sql) counts.push(s);
    }
    const readOnly = { ...connection, readOnly: true };
    const failed = new Set(
        wanted
            .filter(
                (s) =>
                    !s.estimate && /^(UPDATE|DELETE)/i.test(s.statement.trim())
            )
            .map((s) => s.index)
    );
    if (counts.length) {
        const tabId = `estimate-${randomUUID()}`;
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            cancelTab(owner, tabId, { waitMs: 1000 }).catch(() => {});
        }, timeoutMs);
        try {
            await runInTab(
                { owner, tabId, databaseType, connection: readOnly },
                async (session) => {
                    for (const s of counts) {
                        if (timedOut) {
                            failed.add(s.index);
                            continue;
                        }
                        try {
                            const cursor = await session.openCursor(
                                s.estimate.sql,
                                { queryId: `${tabId}-${s.index}` }
                            );
                            const { rows } = await cursor.read(1);
                            await cursor.close().catch(() => {});
                            const n = Number(rows[0]?.[0]);
                            if (!Number.isFinite(n))
                                throw new Error('没有结果');
                            const capped =
                                s.estimate.limit !== undefined &&
                                n > s.estimate.limit;
                            out[s.index] = {
                                rows: capped ? s.estimate.limit : n,
                                source: 'count',
                            };
                        } catch {
                            failed.add(s.index);
                            if (timedOut) continue;
                        }
                    }
                }
            );
        } catch {
            counts.forEach((s) => out[s.index] || failed.add(s.index));
        } finally {
            clearTimeout(timer);
            await closeTab(owner, tabId).catch(() => {});
        }
    }
    if (databaseType !== 'clickhouse') {
        for (const index of failed) {
            if (out[index]) continue;
            const tabId = `estimate-plan-${randomUUID()}`;
            try {
                const result = await explainQuery({
                    owner,
                    tabId,
                    databaseType,
                    connection: readOnly,
                    sql: plan.statements[index].statement,
                    analyze: false,
                });
                const rows = planRows(result.root);
                if (rows !== undefined)
                    out[index] = { rows: Math.round(rows), source: 'plan' };
            } catch {
                // 取不到就不显示
            } finally {
                await closeTab(owner, tabId).catch(() => {});
            }
        }
    }
    return out;
}

/** 执行前的检查：只读连接拒绝；生产连接要输入连接名；有危险语句要单独确认。 */
function checkConfirm({ connection, guard, confirm, plan }) {
    if (connection?.readOnly || guard?.readOnly) {
        throw new Error(
            '该连接为只读，不能执行写语句，请先在连接设置里取消只读'
        );
    }
    if (
        guard?.env === 'prod' &&
        String(confirm?.name ?? '').trim() !== String(guard?.name ?? '').trim()
    ) {
        throw new Error('生产连接需要输入连接名确认后才能执行');
    }
    if (plan.dangers.length && confirm?.dangers !== true) {
        throw new Error(
            '有删除全表、删除对象或清空表的语句，需要勾选确认后才能执行'
        );
    }
}

async function runStatement(session, statement, queryId) {
    const started = Date.now();
    const cursor = await session.openCursor(statement, { queryId });
    try {
        const first = await cursor.read(DISPLAY_ROWS);
        const columns = cursor.columns ?? [];
        return {
            status: 'ok',
            ms: Date.now() - started,
            ...(cursor.affectedRows === undefined ||
            cursor.affectedRows === null
                ? {}
                : { affectedRows: cursor.affectedRows }),
            ...(columns.length
                ? {
                      columns,
                      rows: convertRows(first.rows),
                      fetched: first.rows.length,
                      more: !first.done,
                  }
                : {}),
        };
    } finally {
        await cursor.close().catch(() => {});
    }
}

// 执行日志：执行过的语句各记一条，事务组里的语句带同一个事务编号和组的最终状态。
function logResults({ plan, results, groups, timing, record }) {
    for (const [g, group] of plan.groups.entries()) {
        const status = groups[g].status;
        const tx = group.transactional
            ? {
                  id: randomUUID(),
                  state: status === 'committed' ? 'committed' : 'rolledBack',
              }
            : { state: 'auto' };
        for (const index of group.indexes) {
            const result = results[index];
            if (result.status === 'skipped' || !timing[index]) continue;
            record({
                at: timing[index].at,
                sql: result.statement,
                ms: result.ms ?? timing[index].ms,
                ok: result.status !== 'error',
                error: result.error,
                rows: result.affectedRows,
                tx,
            });
        }
    }
}

/**
 * 按方案执行。expectRows 按输入语句的序号给出应影响的行数，不符时当作出错：当前事务回滚、后面的不再执行。
 * 返回每条语句的结果（ok 已生效、rolledBack 执行过但已回滚、error、skipped 没有执行）
 * 和每组的结果（committed、rolledBack、done、failed、skipped）。
 */
async function executeWrite({
    owner,
    tabId,
    databaseType,
    connection,
    guard,
    confirm,
    sql,
    statements,
    forbidDrop,
    expectRows,
    log,
}) {
    const record = (fields) =>
        log &&
        appendLog({
            ...log,
            source: log.source ?? 'user',
            action: log.action ?? 'write',
            databaseType,
            ...fields,
        });
    let plan;
    try {
        plan = planWrite({ databaseType, sql, statements, forbidDrop });
        checkConfirm({ connection, guard, confirm, plan });
    } catch (error) {
        record({
            sql: sql ?? (statements ?? []).join(';\n'),
            ok: false,
            error: error?.message ?? String(error),
        });
        throw error;
    }
    const id = tabId ?? `write-${randomUUID()}`;
    const results = plan.statements.map((s) => ({
        statement: s.statement,
        status: 'skipped',
    }));
    const groups = plan.groups.map(() => ({ status: 'skipped' }));
    const outcome = { failed: false, cancelled: false, disconnected: false };
    const timing = [];
    try {
        await runInTab(
            {
                owner,
                tabId: id,
                databaseType,
                connection: { ...connection, readOnly: false },
            },
            async (session) => {
                for (const [g, group] of plan.groups.entries()) {
                    if (outcome.failed) break;
                    let open = false;
                    try {
                        if (group.transactional) {
                            await session.command(BEGIN[databaseType]);
                            open = true;
                        }
                        for (const index of group.indexes) {
                            if (session.cancelRequested) {
                                outcome.cancelled = true;
                                throw Object.assign(new Error('已取消'), {
                                    atIndex: index,
                                });
                            }
                            timing[index] = { at: Date.now() };
                            try {
                                results[index] = {
                                    statement: results[index].statement,
                                    ...(await runStatement(
                                        session,
                                        results[index].statement,
                                        `${id}-${index}`
                                    )),
                                };
                            } catch (error) {
                                timing[index].ms =
                                    Date.now() - timing[index].at;
                                throw Object.assign(error, { atIndex: index });
                            }
                            const expected =
                                expectRows?.[
                                    plan.statements[index].source ?? index
                                ];
                            const got = results[index].affectedRows;
                            if (expected !== undefined && got !== expected) {
                                throw Object.assign(
                                    new Error(
                                        `影响了 ${got ?? '未知'} 行，应为 ${expected} 行：数据已被其他人修改或删除，请刷新后重试`
                                    ),
                                    { atIndex: index, unexpectedRows: true }
                                );
                            }
                        }
                        if (open) {
                            await session.command('COMMIT');
                            open = false;
                            groups[g] = { status: 'committed' };
                        } else {
                            groups[g] = { status: 'done' };
                        }
                    } catch (error) {
                        outcome.failed = true;
                        const cancelled =
                            outcome.cancelled || session.cancelRequested;
                        const lost =
                            session.forcedClose ||
                            isDisconnect(error) ||
                            !session.alive?.();
                        outcome.cancelled = cancelled;
                        outcome.disconnected = lost && !cancelled;
                        const at = error.atIndex ?? group.indexes[0];
                        results[at] = {
                            statement: results[at].statement,
                            status: 'error',
                            error:
                                lost && !cancelled
                                    ? DISCONNECTED
                                    : cancelled
                                      ? session.forcedClose
                                          ? '已取消：语句没有及时停下，已强制断开连接，数据库会回滚没有提交的事务'
                                          : '已取消'
                                      : (error?.message ?? String(error)),
                        };
                        if (open && !lost) {
                            await session.command('ROLLBACK').catch(() => {});
                        }
                        if (group.transactional) {
                            for (const index of group.indexes) {
                                if (results[index].status === 'ok')
                                    results[index].status = 'rolledBack';
                            }
                            groups[g] = { status: 'rolledBack' };
                        } else {
                            groups[g] = { status: 'failed' };
                        }
                    }
                }
            }
        );
    } catch (error) {
        if (!outcome.failed) {
            const explained = explainAuthError(error);
            record({
                sql: plan.statements.map((s) => s.statement).join(';\n'),
                ok: false,
                error: explained?.message ?? String(explained),
            });
            throw explained;
        }
    } finally {
        await closeTab(owner, id).catch(() => {});
    }
    if (log) logResults({ plan, results, groups, timing, record });
    const effective = results.filter((r) => r.status === 'ok').length;
    return {
        plan,
        results,
        groups,
        ...outcome,
        rolledBack: groups.some((g) => g.status === 'rolledBack'),
        effective,
    };
}

const cancelWrite = (owner, tabId) => cancelTab(owner, tabId);

module.exports = {
    estimateWrite,
    executeWrite,
    cancelWrite,
    checkConfirm,
    planRows,
    DISCONNECTED,
};
