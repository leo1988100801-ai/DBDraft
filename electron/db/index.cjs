// 主进程的数据库层：按数据库类型选驱动，所有驱动提供同样的会话接口
// （query 返回结果集数组，command 执行不需要结果的语句，close 关闭）。
const postgres = require('./drivers/postgres.cjs');
const mysql = require('./drivers/mysql.cjs');
const clickhouse = require('./drivers/clickhouse.cjs');
const sqlite = require('./drivers/sqlite.cjs');
const {
    normalizeConnection,
    assertTarget,
    explainNetworkError,
} = require('./connection.cjs');
const { openSessionVia } = require('./ssh-tunnel.cjs');

let sqlserver;
let oracle;
const drivers = {
    postgresql: postgres,
    cockroachdb: postgres,
    mysql,
    mariadb: mysql,
    clickhouse,
    sqlite,
    // 用到时才加载 tedious、oracledb。
    get sql_server() {
        sqlserver ??= require('./drivers/sqlserver.cjs');
        return sqlserver;
    },
    set sql_server(driver) {
        sqlserver = driver;
    },
    get oracle() {
        oracle ??= require('./drivers/oracle.cjs');
        return oracle;
    },
    set oracle(driver) {
        oracle = driver;
    },
};

function driverFor(databaseType) {
    const driver = drivers[databaseType];
    if (!driver) throw new Error(`不支持直连的数据库类型：${databaseType}`);
    return driver;
}

// owner：发起请求的窗口，第一次连接跳板机时在这个窗口里确认主机密钥。
async function withSession(databaseType, raw, run, { owner } = {}) {
    const driver = driverFor(databaseType);
    const connection = normalizeConnection(raw, databaseType);
    assertTarget(connection, databaseType);
    try {
        const session = await openSessionVia(driver, connection, databaseType, {
            owner,
        });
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
async function fetchMetadata({ databaseType, connection, query, owner }) {
    driverFor(databaseType);
    if (!query) throw new Error('缺少元数据查询脚本');
    return withSession(
        databaseType,
        connection,
        async (session) => {
            const sets = await session.query(query);
            const last = [...sets].reverse().find((set) => set.rows.length);
            return firstCell(last?.rows[0]);
        },
        { owner }
    );
}

module.exports = {
    drivers,
    driverFor,
    withSession,
    fetchMetadata,
};
