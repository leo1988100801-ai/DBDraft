// 执行计划：按数据库拼 EXPLAIN，一次只分析一条语句。
// “实际执行并分析”会真的执行语句：只放行查询，并放在单独的只读事务里执行完回滚。
// 只读事务挡不住所有写操作（PostgreSQL 的 lo_create 就能执行），回滚是最后一道。
// 标签里有没结束的事务时不做，避免回滚掉用户自己的事务。
const { runInTab, isDisconnect } = require('./sessions.cjs');
const { splitStatements, firstKeyword } = require('./sql-split.cjs');
const { isReadOnlyStatement } = require('./readonly.cjs');
const { closeActive, errorOffset, FORCED_MESSAGE } = require('./query.cjs');
const { parsePlan, ORACLE_PLAN_COLUMNS } = require('./explain-parse.cjs');
const { isAuthFailure, explainAuthError } = require('./connection.cjs');
const { appendLog } = require('../exec-log.cjs');

const isPg = (type) => type === 'postgresql' || type === 'cockroachdb';
const isMy = (type) => type === 'mysql' || type === 'mariadb';

const EXPLAIN_KEYWORDS = new Set(['EXPLAIN', 'ANALYZE', 'DESCRIBE', 'DESC']);
const ORACLE_PLAN_ID = 'DBDRAFT';

// 错误信息里的位置（ClickHouse 的 position N、MySQL 的 at line N）是按拼好的整段 SQL 算的，
// 换算成用户语句里的位置。
const rebaseMessage = (message, added) => {
    const lines = added.split('\n').length - 1;
    return message
        .replace(/\bposition (\d+)/g, (all, n) =>
            Number(n) > added.length
                ? `position ${Number(n) - added.length}`
                : all
        )
        .replace(/\bat line (\d+)/g, (all, n) =>
            lines > 0 && Number(n) > lines
                ? `at line ${Number(n) - lines}`
                : all
        );
};

function explainPrefix(type, analyze) {
    switch (type) {
        case 'postgresql':
            return analyze
                ? 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '
                : 'EXPLAIN (FORMAT JSON) ';
        case 'cockroachdb':
            return analyze ? 'EXPLAIN ANALYZE ' : 'EXPLAIN ';
        case 'mysql':
            return analyze ? 'EXPLAIN ANALYZE ' : 'EXPLAIN FORMAT=JSON ';
        case 'mariadb':
            return analyze ? 'ANALYZE FORMAT=JSON ' : 'EXPLAIN FORMAT=JSON ';
        case 'clickhouse':
            return 'EXPLAIN json = 1, indexes = 1 ';
        case 'sqlite':
            return 'EXPLAIN QUERY PLAN ';
        // 只看计划时在执行前单独打开 SHOWPLAN_ALL（它必须独占一个批次）。
        case 'sql_server':
            return analyze ? 'SET STATISTICS PROFILE ON;\n' : '';
        case 'oracle':
            return `EXPLAIN PLAN SET STATEMENT_ID = '${ORACLE_PLAN_ID}' FOR `;
        default:
            throw new Error(`不支持直连的数据库类型：${type}`);
    }
}

// 检查语句能不能分析，返回要执行的那条语句。
function checkStatement(sql, type, analyze) {
    const statements = splitStatements(sql, type);
    if (statements.length === 0) throw new Error('没有要分析的语句');
    if (statements.length > 1) {
        throw new Error(
            '执行计划一次只能分析一条语句。请把光标放在要分析的语句上，或只选中一条。'
        );
    }
    const statement = statements[0];
    const keyword = firstKeyword(statement, type);
    if (EXPLAIN_KEYWORDS.has(keyword)) {
        throw new Error('这条语句本身就是 EXPLAIN / ANALYZE，直接执行即可。');
    }
    if ((type === 'sqlite' || type === 'oracle') && analyze) {
        throw new Error(
            `${type === 'oracle' ? 'Oracle' : 'SQLite'} 不支持实际执行并分析。可以先看执行计划，执行后在“消息”页看耗时。`
        );
    }
    if (type === 'clickhouse') {
        if (analyze) {
            throw new Error(
                'ClickHouse 不支持实际执行并分析。可以先看执行计划，执行后在“消息”页看耗时。'
            );
        }
        if (keyword !== 'SELECT' && keyword !== 'WITH') {
            throw new Error(
                'ClickHouse 只能分析查询语句（SELECT）的执行计划。'
            );
        }
    }
    if (analyze && !isReadOnlyStatement(statement, type)) {
        throw new Error(
            '“实际执行并分析”会真正执行语句，只能用于查询（SELECT 等）。写语句和 DDL 可以只看执行计划。'
        );
    }
    return statement;
}

// 实际执行时连同开只读事务和回滚一起发出，经过代理时只要一次往返。
function wrap(type, analyze, explain) {
    if (!analyze) return { sql: explain, before: '' };
    if (isPg(type)) {
        const before = 'BEGIN TRANSACTION READ ONLY;\n';
        return { sql: `${before}${explain};\nROLLBACK`, before, tx: true };
    }
    if (isMy(type)) {
        const before = 'START TRANSACTION READ ONLY;\n';
        return { sql: `${before}${explain};\nROLLBACK`, before, tx: true };
    }
    if (type === 'sql_server') {
        const before = 'BEGIN TRANSACTION;\n';
        return {
            sql: `${before}${explain};\nSET STATISTICS PROFILE OFF;\nROLLBACK`,
            before,
            tx: true,
        };
    }
    return { sql: explain, before: '' };
}

const isPlanSet = (set) => set.columns.some((c) => c.name === 'StmtText');

// SQL Server：只看计划时打开 SHOWPLAN_ALL，语句不执行，返回计划行；结束后关掉。
// 实际执行时只保留 STATISTICS PROFILE 的结果，查询本身的结果不读进内存。
async function querySqlServer(session, sql, analyze) {
    if (analyze) return session.query(sql, { keepSet: isPlanSet });
    await session.command('SET SHOWPLAN_ALL ON');
    try {
        return await session.query(sql, { plain: true });
    } finally {
        if (session.alive()) {
            await session.command('SET SHOWPLAN_ALL OFF').catch(() => {});
        }
    }
}

// Oracle：EXPLAIN PLAN 把计划写进会话自己的 PLAN_TABLE，读出后删掉。
// 标签里有未提交的事务时，写入和删除都在这个事务里，互相抵消，不影响用户的修改。
async function queryOracle(session, sql) {
    const clear = `DELETE FROM plan_table WHERE statement_id = '${ORACLE_PLAN_ID}'`;
    await session.command(clear);
    try {
        await session.command(sql);
        return await session.query(
            `SELECT ${ORACLE_PLAN_COLUMNS} FROM plan_table WHERE statement_id = '${ORACLE_PLAN_ID}' ORDER BY id`,
            { plain: true }
        );
    } finally {
        if (session.alive()) await session.command(clear).catch(() => {});
    }
}

// log：执行日志的项目、连接和发起方，不传时不记（内部估算等）。
async function explainQuery({ log, ...request }) {
    if (!log) return runExplain(request);
    const started = Date.now();
    const record = (fields) =>
        appendLog({
            ...log,
            source: log.source ?? 'user',
            action: request.analyze ? 'analyze' : 'explain',
            databaseType: request.databaseType,
            at: started,
            sql: String(request.sql ?? ''),
            ms: Date.now() - started,
            ...fields,
        });
    try {
        const result = await runExplain(request);
        record({ ok: !result.error, error: result.error, ms: result.ms });
        return result;
    } catch (error) {
        record({ ok: false, error: error?.message ?? String(error) });
        throw error;
    }
}

async function runExplain({ sql, analyze = false, ...tab }) {
    const type = tab.databaseType;
    const statement = checkStatement(String(sql ?? ''), type, !!analyze);
    const prefix = explainPrefix(type, !!analyze);
    const explain = `${prefix}${statement}`;
    const wrapped = wrap(type, !!analyze, explain);
    return runInTab(tab, async (session) => {
        await closeActive(session);
        if (wrapped.tx && (await session.inTransaction?.())) {
            throw new Error(
                '当前标签有未结束的事务。实际执行并分析要在单独的只读事务里进行，请先提交或回滚。'
            );
        }
        const started = Date.now();
        let sets;
        try {
            sets =
                type === 'sql_server'
                    ? await querySqlServer(session, wrapped.sql, !!analyze)
                    : type === 'oracle'
                      ? await queryOracle(session, wrapped.sql)
                      : await session.query(wrapped.sql);
        } catch (error) {
            if (wrapped.tx && session.alive()) {
                await session.command('ROLLBACK').catch(() => {});
            }
            if (isDisconnect(error) && !session.cancelRequested) throw error;
            if (isAuthFailure(error)) throw explainAuthError(error);
            const offset = errorOffset(error, wrapped.sql);
            const skip = wrapped.before.length + prefix.length;
            return {
                statement,
                analyze: !!analyze,
                ms: Date.now() - started,
                error: session.forcedClose
                    ? FORCED_MESSAGE
                    : session.cancelRequested
                      ? '查询已取消'
                      : rebaseMessage(
                            error?.message ?? String(error),
                            wrapped.sql.slice(0, skip)
                        ),
                ...(offset !== undefined && offset >= skip
                    ? { errorOffset: offset - skip }
                    : {}),
            };
        }
        const set =
            type === 'sql_server'
                ? [...sets].reverse().find(isPlanSet)
                : (sets.find(
                      (s) => s.columns.length > 0 && s.rows.length > 0
                  ) ?? sets[sets.length - 1]);
        let estimates = [];
        if (type === 'clickhouse') {
            // 每张表估算要读的行数，读不到不影响计划。
            estimates = await session
                .query(`EXPLAIN ESTIMATE ${statement}`)
                .then(([result]) =>
                    result.rows.map((row) =>
                        Object.fromEntries(
                            result.columns.map((c, i) => [c.name, row[i]])
                        )
                    )
                )
                .catch(() => []);
        }
        return {
            statement,
            analyze: !!analyze,
            ms: Date.now() - started,
            ...parsePlan(type, !!analyze, set?.rows, estimates),
        };
    });
}

module.exports = { explainQuery, checkStatement, explainPrefix, rebaseMessage };
