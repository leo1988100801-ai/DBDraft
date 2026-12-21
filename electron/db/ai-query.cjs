// AI 助手对数据库的操作。只用于勾选了“允许 AI 使用”的连接，授权由主进程按连接现在的
// 地址、账号、环境和只读设置核对；每次执行用单独的会话，执行完就关闭，不占用查询标签。
const { randomUUID } = require('node:crypto');
const { executeQuery } = require('./query.cjs');
const { explainQuery } = require('./explain.cjs');
const { closeTab, cancelTab } = require('./sessions.cjs');
const { splitStatements, firstKeyword } = require('./sql-split.cjs');
const { assertReadOnly } = require('./readonly.cjs');
const { listChildren } = require('./catalog.cjs');
const { explainAuthError } = require('./connection.cjs');
const { planWrite } = require('./write-plan.cjs');
const { estimateWrite, executeWrite } = require('./write-exec.cjs');
const { appendLog } = require('../exec-log.cjs');

const CARD_ID = /^[\w.:-]{1,80}$/;
// 卡片里最多显示的行数，更多的到查询标签里看。
const DISPLAY_ROWS = 200;
const MAX_CELL_CHARS = 200;
// 发给模型的内容上限（字符），超出时减少样本行。
const MAX_MODEL_CHARS = 8000;

const tabIdOf = (cardId) => {
    const id = String(cardId ?? '');
    if (!CARD_ID.test(id)) throw new Error('卡片标识无效');
    return `ai-${id}`;
};

// 授权核对用的是请求里连接实际指向的地址，环境和只读取界面传来的项目设置。
function currentGuard(connection, guard) {
    return {
        env: guard?.env,
        readOnly: guard?.readOnly === true,
        host: connection?.host,
        port: connection?.port,
        user: connection?.user,
        database: connection?.database,
    };
}

function createAiQuery({ getGrants, withSavedPassword }) {
    function access(connection, guard) {
        const ref = connection?.ref;
        if (!ref?.scope || !ref?.id) throw new Error('连接标识无效');
        const current = currentGuard(connection, guard);
        const grants = getGrants(ref.scope, ref.id, current);
        if (!grants.ai) {
            throw new Error(
                grants.stale
                    ? '这个连接的设置改过，“允许 AI 使用”已失效，需要在连接设置里重新勾选'
                    : '这个连接没有允许 AI 使用'
            );
        }
        return { options: grants.aiOptions, guard: current };
    }

    async function schema({ owner, databaseType, connection, guard, node }) {
        access(connection, guard);
        try {
            return await listChildren({
                owner,
                databaseType,
                connection: withSavedPassword(connection),
                node,
            });
        } catch (error) {
            throw explainAuthError(error);
        }
    }

    async function runOnce({
        owner,
        cardId,
        databaseType,
        connection,
        sql,
        log,
    }) {
        const tabId = tabIdOf(cardId);
        try {
            return await executeQuery({
                owner,
                tabId,
                databaseType,
                connection: withSavedPassword(connection),
                sql,
                log,
            });
        } catch (error) {
            throw explainAuthError(error);
        } finally {
            await closeTab(owner, tabId).catch(() => {});
        }
    }

    function checkRead(request) {
        const { options } = access(request.connection, request.guard);
        const statements = splitStatements(
            String(request.sql ?? ''),
            request.databaseType
        );
        if (statements.length === 0) throw new Error('没有要执行的语句');
        if (statements.length > 1) {
            throw new Error('AI 查询一次只能执行一条语句');
        }
        try {
            assertReadOnly(statements, request.databaseType);
        } catch (error) {
            const wrapped = new Error(
                '这条语句没有通过只读检查，没有执行：run_query 只能执行只读查询（SELECT、SHOW、DESCRIBE、不带 ANALYZE 的 EXPLAIN 等）。如果是查询，请检查关键字拼写和语法；修改数据或结构请用 propose_sql。'
            );
            wrapped.code = error.code;
            throw wrapped;
        }
        return options;
    }

    function checkWrite(request) {
        const { guard } = access(request.connection, request.guard);
        if (guard.env === 'prod') {
            throw new Error('生产连接只读，AI 生成的写语句不能执行');
        }
        if (guard.readOnly) {
            throw new Error('该连接为只读，AI 生成的写语句不能执行');
        }
        planWrite({
            databaseType: request.databaseType,
            sql: String(request.sql ?? ''),
        });
    }

    /** 出卡片前检查授权和语句，不连接数据库。 */
    async function check(request) {
        if (request.mode === 'write') checkWrite(request);
        else checkRead(request);
        return { ok: true };
    }

    /** 只读查询，一次一条；不管连接是否只读，都按只读检查并用只读会话执行。 */
    async function run(request) {
        const sql = String(request.sql ?? '');
        let options;
        try {
            options = checkRead(request);
        } catch (error) {
            if (request.log) {
                appendLog({
                    ...request.log,
                    databaseType: request.databaseType,
                    sql,
                    ok: false,
                    error: error?.message ?? String(error),
                });
            }
            throw error;
        }
        const out = await runOnce({
            ...request,
            connection: { ...request.connection, readOnly: true },
            sql,
        });
        const result = toCardResult(out.results[0]);
        return { ...result, ...summarizeForModel(out.results[0], options) };
    }

    /** 写入卡片的执行方案和估算影响行数；生产连接和只读连接一律拒绝。 */
    async function plan(request) {
        checkWrite(request);
        const out = planWrite({
            databaseType: request.databaseType,
            sql: String(request.sql ?? ''),
        });
        try {
            const estimates = await estimateWrite({
                owner: request.owner,
                databaseType: request.databaseType,
                connection: withSavedPassword(request.connection),
                plan: out,
            });
            return { plan: out, estimates };
        } catch (error) {
            throw explainAuthError(error);
        }
    }

    /** 写语句和 DDL 按执行方案执行；生产连接和只读连接一律拒绝。 */
    async function write(request) {
        checkWrite(request);
        return executeWrite({
            owner: request.owner,
            tabId: tabIdOf(request.cardId),
            databaseType: request.databaseType,
            connection: withSavedPassword(request.connection),
            guard: request.guard,
            confirm: request.confirm,
            sql: String(request.sql ?? ''),
            log: request.log,
        });
    }

    /** 只看执行计划，不实际执行；写语句也只取计划。用只读的临时会话，用完关闭。 */
    async function explain({
        owner,
        databaseType,
        connection,
        guard,
        sql,
        log,
    }) {
        access(connection, guard);
        const [first] = splitStatements(String(sql ?? ''), databaseType);
        if (
            first &&
            ['EXPLAIN', 'ANALYZE', 'DESCRIBE', 'DESC'].includes(
                firstKeyword(first, databaseType)
            )
        ) {
            throw new Error(
                'sql 里不要写 EXPLAIN：explain_query 只取执行计划，不支持 ANALYZE 实际执行，写语句也不能实际执行。请只传语句本身。'
            );
        }
        const tabId = `ai-explain-${randomUUID()}`;
        try {
            return await explainQuery({
                owner,
                tabId,
                databaseType,
                connection: withSavedPassword({
                    ...connection,
                    readOnly: true,
                }),
                sql: String(sql ?? ''),
                analyze: false,
                log,
            });
        } catch (error) {
            throw explainAuthError(error);
        } finally {
            await closeTab(owner, tabId).catch(() => {});
        }
    }

    const cancel = async ({ owner, cardId }) =>
        cancelTab(owner, tabIdOf(cardId));

    return { access, schema, check, run, plan, write, explain, cancel };
}

function toCardResult(r) {
    if (!r) return { error: '没有执行任何语句', ms: 0 };
    if (r.error) {
        return {
            error: r.error,
            ms: r.ms,
            ...(r.errorOffset === undefined
                ? {}
                : { errorOffset: r.errorOffset }),
        };
    }
    return {
        columns: r.columns ?? [],
        rows: (r.rows ?? []).slice(0, DISPLAY_ROWS),
        fetched: r.fetched ?? 0,
        more: !r.done,
        ms: r.ms,
    };
}

// 排除的列支持 * 通配，不区分大小写。
function columnMatcher(patterns) {
    const regexes = (patterns ?? []).map(
        (p) =>
            new RegExp(
                `^${p
                    .split('*')
                    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
                    .join('.*')}$`,
                'i'
            )
    );
    return (name) => regexes.some((r) => r.test(name));
}

const clipCell = (value) => {
    if (value === null || value === undefined) return null;
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (text.length <= MAX_CELL_CHARS) return value;
    return `${text.slice(0, MAX_CELL_CHARS)}…（共 ${text.length} 字）`;
};

/**
 * 发给模型的内容。默认只有列名、行数、耗时和报错；连接开启了“发送样本行”时
 * 再带前 N 行，排除的列不带值。返回的 text 就是实际发送的内容。
 */
function summarizeForModel(r, options) {
    if (!r || r.error) {
        return {
            sentData: false,
            modelText: JSON.stringify({
                error: r?.error ?? '没有执行任何语句',
                hint: '请根据报错修正语句后重新调用 run_query，修正后的语句仍需用户确认',
            }),
        };
    }
    const columns = (r.columns ?? []).map((c) => c.name);
    const isExcluded = columnMatcher(options?.excludeColumns);
    const excluded = columns.filter(isExcluded);
    const base = {
        columns,
        rowCount: r.fetched ?? 0,
        ...(r.done ? {} : { moreRows: true }),
        ms: r.ms,
    };
    const want = Math.min(options?.sampleRows ?? 0, r.rows?.length ?? 0);
    if (want <= 0) {
        return {
            sentData: false,
            modelText: JSON.stringify({
                ...base,
                note: '按连接设置没有发送行数据，结果已显示在用户的卡片里。不要猜测具体数值；需要时请用户查看结果，或在连接设置里开启“发送样本行”。',
            }),
        };
    }
    const sample = r.rows.slice(0, want).map((row) => {
        const item = {};
        columns.forEach((name, i) => {
            if (!isExcluded(name)) item[name] = clipCell(row[i]);
        });
        return item;
    });
    const extra = excluded.length ? { excludedColumns: excluded } : {};
    let rows = sample.length;
    let text = JSON.stringify({ ...base, ...extra, sampleRows: sample });
    while (rows > 0 && text.length > MAX_MODEL_CHARS) {
        rows = Math.floor(rows / 2);
        text = JSON.stringify({
            ...base,
            ...extra,
            sampleRows: sample.slice(0, rows),
            sampleTruncated: true,
        });
    }
    return { sentData: rows > 0, modelText: text };
}

module.exports = {
    createAiQuery,
    summarizeForModel,
    columnMatcher,
    DISPLAY_ROWS,
    MAX_MODEL_CHARS,
};
