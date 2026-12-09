// 主进程的数据库层：按数据库类型选驱动，所有驱动提供同样的会话接口
// （query 返回结果集数组，command 执行不需要结果的语句，close 关闭）。
const postgres = require('./drivers/postgres.cjs');
const mysql = require('./drivers/mysql.cjs');
const clickhouse = require('./drivers/clickhouse.cjs');
const {
    normalizeConnection,
    explainNetworkError,
} = require('./connection.cjs');

const drivers = {
    postgresql: postgres,
    cockroachdb: postgres,
    mysql,
    mariadb: mysql,
    clickhouse,
};

function driverFor(databaseType) {
    const driver = drivers[databaseType];
    if (!driver) throw new Error(`不支持直连的数据库类型：${databaseType}`);
    return driver;
}

async function withSession(databaseType, raw, run) {
    const driver = driverFor(databaseType);
    const connection = normalizeConnection(raw);
    if (!connection.host) throw new Error('请填写主机地址');
    try {
        const session = await driver.openSession(connection);
        try {
            return await run(session);
        } finally {
            await session.close();
        }
    } catch (error) {
        throw explainNetworkError(error, connection);
    }
}

function firstCell(row) {
    if (!row) throw new Error('查询没有返回结果');
    const value = row[0];
    if (value === null || value === undefined) {
        throw new Error('查询结果为空');
    }
    return Buffer.isBuffer(value) ? value.toString('utf8') : String(value);
}

// 执行继承自 ChartDB 的“智能查询”，返回它生成的那个 JSON 单元格，
// 和用户手动粘贴的结果完全一样。元数据在最后一个有行的结果集里。
async function fetchMetadata({ databaseType, connection, query }) {
    driverFor(databaseType);
    if (!query) throw new Error('缺少元数据查询脚本');
    return withSession(databaseType, connection, async (session) => {
        const sets = await session.query(query);
        const last = [...sets].reverse().find((set) => set.rows.length);
        return firstCell(last?.rows[0]);
    });
}

const stripComments = (sql) =>
    sql
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .trim();

const destructive =
    /\bdrop\s+(?!default\b|not\s+null\b|identity\b|expression\b)|\btruncate\b/i;

// 逐条执行确认过的同步语句，遇到第一个错误就停，后面的标为跳过。
// PostgreSQL 放在一个事务里，失败时全部回滚；CockroachDB、MySQL、ClickHouse 的 DDL 不支持或不保证事务。
async function executeStatements({ databaseType, connection, statements }) {
    driverFor(databaseType);
    if (!Array.isArray(statements) || statements.length === 0) {
        throw new Error('没有要执行的语句');
    }
    const cleaned = statements.map((s) => stripComments(String(s)));
    if (cleaned.some((s) => destructive.test(s))) {
        throw new Error('不执行 DROP / TRUNCATE 语句，请从列表中去掉');
    }
    const transactional = databaseType === 'postgresql';
    return withSession(databaseType, connection, async (session) => {
        if (transactional) await session.command('BEGIN');
        const results = [];
        let failed = false;
        for (const statement of cleaned) {
            if (failed) {
                results.push({ status: 'skipped' });
                continue;
            }
            const started = Date.now();
            try {
                await session.command(statement);
                results.push({ status: 'ok', ms: Date.now() - started });
            } catch (error) {
                failed = true;
                results.push({
                    status: 'error',
                    ms: Date.now() - started,
                    error: error?.message ?? String(error),
                });
            }
        }
        const outcome = { results, failed };
        if (transactional) {
            if (failed) {
                await session.command('ROLLBACK').catch(() => {});
                outcome.rolledBack = true;
            } else {
                await session.command('COMMIT');
            }
        }
        return outcome;
    });
}

module.exports = {
    drivers,
    driverFor,
    withSession,
    fetchMetadata,
    executeStatements,
};
