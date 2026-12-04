// Runs the "smart query" (inherited from ChartDB) against a live database and returns the
// single JSON cell it produces, exactly as if the user had pasted it.
const { Client: PgClient } = require('pg');
const mysql = require('mysql2/promise');
const {
    createClient: createClickHouseClient,
    ClickHouseLogLevel,
} = require('@clickhouse/client');

const CONNECT_TIMEOUT_MS = 15000;
const QUERY_TIMEOUT_MS = 300000;

function firstCell(row) {
    if (!row) throw new Error('查询没有返回结果');
    const value = Array.isArray(row) ? row[0] : Object.values(row)[0];
    if (value === null || value === undefined) {
        throw new Error('查询结果为空');
    }
    return Buffer.isBuffer(value) ? value.toString('utf8') : String(value);
}

async function queryPostgres(conn, query) {
    const client = new PgClient({
        host: conn.host,
        port: conn.port || 5432,
        user: conn.user,
        password: conn.password,
        database: conn.database || 'postgres',
        ssl: conn.ssl ? { rejectUnauthorized: false } : undefined,
        connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
        statement_timeout: QUERY_TIMEOUT_MS,
        application_name: 'dbdraft',
    });
    await client.connect();
    try {
        const result = await client.query(query);
        const last = Array.isArray(result)
            ? [...result].reverse().find((r) => r.rows?.length)
            : result;
        return firstCell(last?.rows?.[0]);
    } finally {
        await client.end().catch(() => {});
    }
}

async function queryMySQL(conn, query) {
    if (!conn.database) throw new Error('MySQL / MariaDB 需要填写数据库名');
    const connection = await mysql.createConnection({
        host: conn.host,
        port: conn.port || 3306,
        user: conn.user,
        password: conn.password,
        database: conn.database,
        ssl: conn.ssl ? { rejectUnauthorized: false } : undefined,
        connectTimeout: CONNECT_TIMEOUT_MS,
        multipleStatements: true,
        rowsAsArray: true,
    });
    try {
        const [results] = await connection.query({
            sql: query,
            timeout: QUERY_TIMEOUT_MS,
        });
        // With multipleStatements the result is one entry per statement;
        // the metadata JSON is in the last one that returned rows.
        const resultSets = Array.isArray(results?.[0]?.[0])
            ? results
            : [results];
        const last = [...resultSets]
            .reverse()
            .find((rows) => Array.isArray(rows) && rows.length);
        return firstCell(last?.[0]);
    } finally {
        await connection.end().catch(() => {});
    }
}

async function queryClickHouse(conn, query) {
    const client = createClickHouseClient({
        url: `${conn.ssl ? 'https' : 'http'}://${conn.host}:${conn.port || (conn.ssl ? 8443 : 8123)}`,
        username: conn.user || 'default',
        password: conn.password || '',
        database: conn.database || 'default',
        request_timeout: QUERY_TIMEOUT_MS,
        application: 'dbdraft',
        log: { level: ClickHouseLogLevel.OFF },
    });
    try {
        const resultSet = await client.query({
            query: query.trim().replace(/;\s*$/, ''),
            format: 'JSONCompactEachRow',
        });
        const rows = await resultSet.json();
        return firstCell(rows[0]);
    } finally {
        await client.close().catch(() => {});
    }
}

const runners = {
    postgresql: queryPostgres,
    cockroachdb: queryPostgres,
    mysql: queryMySQL,
    mariadb: queryMySQL,
    clickhouse: queryClickHouse,
};

// Pasted hosts often carry spaces, line breaks or zero-width characters that
// make DNS lookups fail with ENOTFOUND.
const invisible = /[\s\u200b-\u200d\u2060\ufeff]/g;
function normalizeConnection(connection) {
    const host = String(connection?.host ?? '')
        .replace(invisible, '')
        .replace(/^[a-z]+:\/\//i, '')
        .replace(/\/.*$/, '');
    return {
        ...connection,
        host,
        user: connection?.user?.trim(),
        database: connection?.database?.trim(),
        port: Number(String(connection?.port ?? '').trim()) || undefined,
    };
}

function explainNetworkError(error, connection) {
    const target = `${connection.host}${connection.port ? ':' + connection.port : ''}`;
    const hints = {
        ENOTFOUND: `找不到主机 ${connection.host}（域名解析失败）。请检查地址是否写错；如果是内网地址，需要先连上 VPN 或公司网络。`,
        EAI_AGAIN: `暂时无法解析主机 ${connection.host}，请检查网络/DNS 后重试。`,
        ECONNREFUSED: `${target} 拒绝连接，请检查端口是否正确、数据库是否允许外部访问。`,
        ETIMEDOUT: `连接 ${target} 超时。常见原因：本机 IP 不在数据库白名单里，或需要 VPN。`,
        ECONNRESET: `与 ${target} 的连接被断开，可能需要开启/关闭 SSL，或被防火墙拦截。`,
    };
    const hint = hints[error?.code];
    if (!hint) return error;
    const wrapped = new Error(`${hint}\n（原始错误：${error.message}）`);
    wrapped.code = error.code;
    return wrapped;
}

async function fetchMetadata({ databaseType, connection: raw, query }) {
    const run = runners[databaseType];
    if (!run) throw new Error(`不支持直连的数据库类型：${databaseType}`);
    const connection = normalizeConnection(raw);
    if (!connection.host) throw new Error('请填写主机地址');
    if (!query) throw new Error('缺少元数据查询脚本');
    return run(connection, query).catch((error) => {
        throw explainNetworkError(error, connection);
    });
}

// Executes reviewed DDL statements one by one and stops at the first error.
// PostgreSQL runs them in a single transaction, so a failure rolls back all of them.
const stripComments = (sql) =>
    sql
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .trim();

async function executeSequentially(statements, runOne) {
    const results = [];
    let failed = false;
    for (const statement of statements) {
        if (failed) {
            results.push({ status: 'skipped' });
            continue;
        }
        const started = Date.now();
        try {
            await runOne(statement);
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
    return { results, failed };
}

async function executePostgres(conn, statements, { transactional }) {
    const client = new PgClient({
        host: conn.host,
        port: conn.port || 5432,
        user: conn.user,
        password: conn.password,
        database: conn.database || 'postgres',
        ssl: conn.ssl ? { rejectUnauthorized: false } : undefined,
        connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
        statement_timeout: QUERY_TIMEOUT_MS,
        application_name: 'dbdraft',
    });
    await client.connect();
    try {
        if (transactional) await client.query('BEGIN');
        const outcome = await executeSequentially(statements, (sql) =>
            client.query(sql)
        );
        if (transactional) {
            if (outcome.failed) {
                await client.query('ROLLBACK').catch(() => {});
                outcome.rolledBack = true;
            } else {
                await client.query('COMMIT');
            }
        }
        return outcome;
    } finally {
        await client.end().catch(() => {});
    }
}

async function executeMySQL(conn, statements) {
    if (!conn.database) throw new Error('MySQL / MariaDB 需要填写数据库名');
    const connection = await mysql.createConnection({
        host: conn.host,
        port: conn.port || 3306,
        user: conn.user,
        password: conn.password,
        database: conn.database,
        ssl: conn.ssl ? { rejectUnauthorized: false } : undefined,
        connectTimeout: CONNECT_TIMEOUT_MS,
        multipleStatements: true,
    });
    try {
        return await executeSequentially(statements, (sql) =>
            connection.query({ sql, timeout: QUERY_TIMEOUT_MS })
        );
    } finally {
        await connection.end().catch(() => {});
    }
}

async function executeClickHouse(conn, statements) {
    const client = createClickHouseClient({
        url: `${conn.ssl ? 'https' : 'http'}://${conn.host}:${conn.port || (conn.ssl ? 8443 : 8123)}`,
        username: conn.user || 'default',
        password: conn.password || '',
        database: conn.database || 'default',
        request_timeout: QUERY_TIMEOUT_MS,
        application: 'dbdraft',
        log: { level: ClickHouseLogLevel.OFF },
    });
    try {
        return await executeSequentially(statements, (sql) =>
            client.command({ query: sql.replace(/;\s*$/, '') })
        );
    } finally {
        await client.close().catch(() => {});
    }
}

async function executeStatements({
    databaseType,
    connection: raw,
    statements,
}) {
    const connection = normalizeConnection(raw);
    if (!connection.host) throw new Error('请填写主机地址');
    if (!Array.isArray(statements) || statements.length === 0) {
        throw new Error('没有要执行的语句');
    }
    const cleaned = statements.map((s) => stripComments(String(s)));
    const destructive =
        /\bdrop\s+(?!default\b|not\s+null\b|identity\b|expression\b)|\btruncate\b/i;
    if (cleaned.some((s) => destructive.test(s))) {
        throw new Error('不执行 DROP / TRUNCATE 语句，请从列表中去掉');
    }
    const conn = { ...connection, port: Number(connection.port) || undefined };
    switch (databaseType) {
        case 'postgresql':
            return executePostgres(conn, cleaned, { transactional: true });
        case 'cockroachdb':
            return executePostgres(conn, cleaned, { transactional: false });
        case 'mysql':
        case 'mariadb':
            return executeMySQL(conn, cleaned);
        case 'clickhouse':
            return executeClickHouse(conn, cleaned);
        default:
            throw new Error(`不支持直连的数据库类型：${databaseType}`);
    }
}

module.exports = { fetchMetadata, executeStatements };
