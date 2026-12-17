// 命令行的查询：一次一条，只能是只读语句（不管连接设置如何），用单独的只读会话执行，
// 执行完就关闭。导出时用游标读出全部行写进文件，不受 --limit 限制。
const { randomUUID } = require('node:crypto');
const { runInTab, cancelTab, closeTab } = require('../db/sessions.cjs');
const { splitStatements, firstKeyword } = require('../db/sql-split.cjs');
const { assertReadOnly } = require('../db/readonly.cjs');
const { convertRows } = require('../db/convert.cjs');
const { explainAuthError } = require('../db/connection.cjs');
const { streamQueryToFile, cancelExport } = require('../db/export/jobs.cjs');
const { explainQuery } = require('../db/explain.cjs');

const OWNER = 'cli';
const BATCH_ROWS = 1000;

const withExit = (message, exitCode) =>
    Object.assign(new Error(message), { exitCode });

/** 返回要执行的那一条语句；多条、空语句或写语句时报错，不连接数据库。 */
function checkSql(sql, databaseType) {
    const statements = splitStatements(String(sql ?? ''), databaseType);
    if (statements.length === 0) throw withExit('没有要执行的语句', 2);
    if (statements.length > 1) {
        throw withExit('命令行一次只能执行一条语句', 2);
    }
    try {
        assertReadOnly(statements, databaseType);
    } catch {
        throw withExit(
            '命令行只能执行只读查询（SELECT、SHOW、DESCRIBE、不带 ANALYZE 的 EXPLAIN 等），这条语句没有执行',
            3
        );
    }
    return statements[0];
}

let running = null;

async function runQuery({ databaseType, connection, sql, limit }) {
    const statement = checkSql(sql, databaseType);
    const tabId = `query-${randomUUID()}`;
    const started = Date.now();
    const job = { kind: 'query', tabId, cancelled: false };
    running = job;
    try {
        return await runInTab(
            {
                owner: OWNER,
                tabId,
                databaseType,
                connection: { ...connection, readOnly: true },
            },
            async (session) => {
                const cursor = await session.openCursor(statement, {
                    queryId: `${tabId}-0`,
                });
                try {
                    const rows = [];
                    let done = false;
                    while (rows.length < limit) {
                        const batch = await cursor.read(
                            Math.min(BATCH_ROWS, limit - rows.length)
                        );
                        rows.push(...convertRows(batch.rows));
                        if (batch.done) {
                            done = true;
                            break;
                        }
                    }
                    const more =
                        !done && (await cursor.read(1)).rows.length > 0;
                    return {
                        columns: cursor.columns,
                        rows,
                        more,
                        ms: Date.now() - started,
                    };
                } finally {
                    await cursor.close().catch(() => {});
                }
            }
        );
    } catch (error) {
        if (job.cancelled) throw new Error('查询已取消');
        throw explainAuthError(error);
    } finally {
        running = null;
        await closeTab(OWNER, tabId).catch(() => {});
    }
}

/** 只取执行计划（不带 ANALYZE，不执行语句），用只读的临时会话，用完关闭。 */
async function explainSql({ databaseType, connection, sql }) {
    const [first] = splitStatements(String(sql ?? ''), databaseType);
    if (
        first &&
        ['EXPLAIN', 'ANALYZE', 'DESCRIBE', 'DESC'].includes(
            firstKeyword(first, databaseType)
        )
    ) {
        throw withExit(
            '只传语句本身，不要写 EXPLAIN：explain 只取执行计划，不支持 ANALYZE 实际执行',
            2
        );
    }
    const tabId = `explain-${randomUUID()}`;
    const job = { kind: 'query', tabId, cancelled: false };
    running = job;
    try {
        const result = await explainQuery({
            owner: OWNER,
            tabId,
            databaseType,
            connection: { ...connection, readOnly: true },
            sql: String(sql ?? ''),
            analyze: false,
        });
        if (result.error) throw new Error(result.error);
        return result;
    } catch (error) {
        if (job.cancelled) throw new Error('已取消');
        throw explainAuthError(error);
    } finally {
        running = null;
        await closeTab(OWNER, tabId).catch(() => {});
    }
}

async function exportQuery({
    databaseType,
    connection,
    sql,
    file,
    format,
    options,
}) {
    checkSql(sql, databaseType);
    const jobId = `cli-${randomUUID()}`;
    running = { kind: 'export', jobId };
    try {
        return await streamQueryToFile({
            owner: OWNER,
            jobId,
            file,
            databaseType,
            connection,
            sql,
            format,
            options: options ?? {},
        });
    } finally {
        running = null;
    }
}

/** 终端按 Ctrl+C 或启动脚本退出时，停下数据库里正在执行的语句。 */
async function cancelRunning() {
    const job = running;
    if (!job) return;
    if (job.kind === 'query') {
        job.cancelled = true;
        await cancelTab(OWNER, job.tabId);
    } else {
        await cancelExport({ owner: OWNER, jobId: job.jobId });
    }
}

module.exports = {
    checkSql,
    runQuery,
    explainSql,
    exportQuery,
    cancelRunning,
};
