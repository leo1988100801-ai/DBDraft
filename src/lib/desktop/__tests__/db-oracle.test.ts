import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';
import { DatabaseType } from '@/lib/domain/database-type';
import { statementRanges } from '@/lib/desktop/query/sql-statements';
import {
    oracleName,
    qualifiedName,
    quoteIdent,
    selectFirst,
} from '@/lib/desktop/query/sql-ident';

const require = createRequire(import.meta.url);
const {
    oracleKind,
    connectionConfig,
    plainError,
} = require('../../../../electron/db/drivers/oracle.cjs');
const { splitStatements } = require('../../../../electron/db/sql-split.cjs');
const { isReadOnlyStatement } = require('../../../../electron/db/readonly.cjs');
const {
    planWrite,
    manualKind,
} = require('../../../../electron/db/write-plan.cjs');
const { parsePlan } = require('../../../../electron/db/explain-parse.cjs');
const {
    explainPrefix,
    explainQuery,
} = require('../../../../electron/db/explain.cjs');
const { drivers } = require('../../../../electron/db/index.cjs');
const query = require('../../../../electron/db/query.cjs');
const sessions = require('../../../../electron/db/sessions.cjs');
const {
    listChildren,
    objectDdl,
    oraTypeText,
} = require('../../../../electron/db/catalog.cjs');
const {
    tableEditInfo,
    buildEditStatements,
} = require('../../../../electron/db/table-edit.cjs');
const {
    sqlLiteral,
    quoteIdent: exportIdent,
    qualifiedTable,
} = require('../../../../electron/db/export/formats.cjs');
const {
    explainNetworkError,
    normalizeConnection,
} = require('../../../../electron/db/connection.cjs');

const T = 'oracle';

describe('Oracle 驱动的辅助函数', () => {
    it('列类型归类', () => {
        expect(oracleKind('NUMBER')).toBe('number');
        expect(oracleKind('BINARY_DOUBLE')).toBe('number');
        expect(oracleKind('DATE')).toBe('time');
        expect(oracleKind('TIMESTAMP WITH TIME ZONE')).toBe('time');
        expect(oracleKind('BLOB')).toBe('binary');
        expect(oracleKind('RAW')).toBe('binary');
        expect(oracleKind('BOOLEAN')).toBe('bool');
        expect(oracleKind('JSON')).toBe('json');
        expect(oracleKind('VARCHAR2')).toBe('text');
        expect(oracleKind('CLOB')).toBe('text');
    });

    it('连接串：主机:端口/服务名，SSL 用 tcps；以“(”开头的是完整描述符', () => {
        expect(
            connectionConfig({
                host: 'db.local',
                port: 1522,
                user: 'scott',
                password: 'p',
                database: 'ORCLPDB1',
            })
        ).toMatchObject({
            user: 'scott',
            password: 'p',
            connectString: 'db.local:1522/ORCLPDB1',
        });
        expect(connectionConfig({ host: 'h', ssl: true }).connectString).toBe(
            'tcps://h:1521/FREEPDB1'
        );
        const descriptor =
            '(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=h)(PORT=1521))(CONNECT_DATA=(SERVICE_NAME=s)))';
        expect(
            connectionConfig({ host: descriptor, port: 9, database: 'x' })
                .connectString
        ).toBe(descriptor);
        expect(normalizeConnection({ host: ` ${descriptor} ` }, T).host).toBe(
            descriptor
        );
        expect(
            normalizeConnection({ host: 'tcp://h/x' }, 'postgresql').host
        ).toBe('h');
    });

    it('错误转换：取消、连不上、断开、出错位置', () => {
        expect(
            plainError(
                Object.assign(new Error('ORA-01013'), { errorNum: 1013 })
            )
        ).toMatchObject({ message: '查询已取消', code: 'ECANCEL' });
        expect(
            plainError(
                Object.assign(
                    new Error(
                        'NJS-503: connection to host 127.0.0.1 port 1 could not be established. (CONNECTION_ID=x)\nconnect ECONNREFUSED 127.0.0.1:1'
                    ),
                    { code: 'NJS-503' }
                )
            ).code
        ).toBe('ECONNREFUSED');
        expect(
            plainError(Object.assign(new Error('closed'), { code: 'NJS-500' }))
                .code
        ).toBe('ECONNRESET');
        const located = plainError(
            Object.assign(
                new Error('ORA-00942: table or view does not exist'),
                {
                    code: 'ORA-00942',
                    offset: 14,
                }
            )
        );
        expect(located.code).toBe('ORA-00942');
        expect(located.position).toBe(15);
        expect(
            plainError(Object.assign(new Error('x'), { offset: 0 })).position
        ).toBeUndefined();
    });

    it('用户名或密码错误', () => {
        const target = { host: 'h', port: 1521 };
        expect(
            explainNetworkError(
                Object.assign(
                    new Error(
                        'ORA-01017: invalid credential or not authorized; logon denied'
                    ),
                    { code: 'ORA-01017', errorNum: 1017 }
                ),
                target
            ).code
        ).toBe('DB_AUTH_FAILED');
    });

    it('端口没开时给出连接被拒绝', async () => {
        const {
            openSession,
        } = require('../../../../electron/db/drivers/oracle.cjs');
        const error = await openSession({
            host: '127.0.0.1',
            port: 1,
            user: 'u',
            password: 'x',
            database: 'FREEPDB1',
        }).catch((e: Error) => e);
        expect((error as { code?: string }).code).toBe('ECONNREFUSED');
        expect(
            explainNetworkError(error, { host: '127.0.0.1', port: 1 }).message
        ).toContain('拒绝');
    });
});

// 模拟 oracledb：按脚本返回结果，记录每条语句和是否自动提交，支持中断和结果集分批读取。
interface Reply {
    metaData?: { name: string; dbTypeName: string }[];
    rows?: unknown[][];
    rowsAffected?: number;
    implicit?: unknown[][][];
    hang?: boolean;
    error?: Error;
}
let reply: (sql: string) => Reply = () => ({});
const executed: { sql: string; autoCommit: boolean }[] = [];
const fetched: number[] = [];
const fakeConnections: FakeOracleConnection[] = [];

class FakeResultSet {
    closed = false;
    constructor(
        public metaData: Reply['metaData'],
        private rows: unknown[][]
    ) {}
    async getRows(n: number) {
        fetched.push(n);
        return this.rows.splice(0, n);
    }
    async close() {
        this.closed = true;
    }
}

class FakeOracleConnection {
    transactionInProgress = false;
    callTimeout = 0;
    healthy = true;
    rolledBack = 0;
    private wake: (() => void) | null = null;
    constructor() {
        fakeConnections.push(this);
    }
    async execute(
        sql: string,
        _binds: unknown[],
        options: { autoCommit?: boolean; resultSet?: boolean } = {}
    ) {
        executed.push({ sql, autoCommit: !!options.autoCommit });
        const r = reply(sql);
        if (r.hang) {
            await new Promise<void>((resolve) => (this.wake = resolve));
            throw Object.assign(
                new Error(
                    'ORA-01013: user requested cancel of current operation'
                ),
                { errorNum: 1013, code: 'ORA-01013' }
            );
        }
        if (r.error) throw r.error;
        if (/^\s*(COMMIT|ROLLBACK)\b/i.test(sql)) {
            this.transactionInProgress = false;
        } else if (
            /^\s*(INSERT|UPDATE|DELETE|SET TRANSACTION)/i.test(sql) &&
            !options.autoCommit
        ) {
            this.transactionInProgress = true;
        }
        if (r.implicit) {
            return {
                implicitResults: r.implicit.map(
                    (rows) =>
                        new FakeResultSet(
                            [{ name: 'N', dbTypeName: 'NUMBER' }],
                            rows
                        )
                ),
            };
        }
        if (r.metaData) {
            if (options.resultSet) {
                return {
                    metaData: r.metaData,
                    resultSet: new FakeResultSet(r.metaData, [
                        ...(r.rows ?? []),
                    ]),
                };
            }
            return { metaData: r.metaData, rows: r.rows ?? [] };
        }
        return { rowsAffected: r.rowsAffected };
    }
    isHealthy() {
        return this.healthy;
    }
    async rollback() {
        this.rolledBack += 1;
        this.transactionInProgress = false;
    }
    async breakExecution() {
        this.wake?.();
        this.wake = null;
    }
    async close() {
        this.healthy = false;
    }
}

const fakeOracledb = {
    DB_TYPE_NUMBER: 'NUMBER',
    DB_TYPE_DATE: 'DATE',
    DB_TYPE_TIMESTAMP: 'TIMESTAMP',
    DB_TYPE_TIMESTAMP_TZ: 'TIMESTAMP_TZ',
    DB_TYPE_TIMESTAMP_LTZ: 'TIMESTAMP_LTZ',
    DB_TYPE_INTERVAL_DS: 'INTERVAL_DS',
    DB_TYPE_INTERVAL_YM: 'INTERVAL_YM',
    DB_TYPE_CLOB: 'CLOB',
    DB_TYPE_NCLOB: 'NCLOB',
    DB_TYPE_BLOB: 'BLOB',
    STRING: 'STRING',
    BUFFER: 'BUFFER',
    OUT_FORMAT_ARRAY: 4001,
    getConnection: async () => new FakeOracleConnection(),
};

function loadWithFakeOracledb() {
    const driverPath =
        require.resolve('../../../../electron/db/drivers/oracle.cjs');
    const oraclePath = require.resolve('oracledb', {
        paths: [path.dirname(driverPath)],
    });
    const savedOracle = require.cache[oraclePath];
    const savedDriver = require.cache[driverPath];
    require.cache[oraclePath] = {
        id: oraclePath,
        filename: oraclePath,
        loaded: true,
        exports: fakeOracledb,
    } as never;
    delete require.cache[driverPath];
    try {
        return require(driverPath);
    } finally {
        require.cache[oraclePath] = savedOracle;
        require.cache[driverPath] = savedDriver;
    }
}

describe('Oracle 会话（模拟 oracledb）', () => {
    const fake = loadWithFakeOracledb();
    const open = (extra = {}) =>
        fake.openSession({ host: 'h', user: 'scott', password: 'p', ...extra });
    const numbers = (n: number) => Array.from({ length: n }, (_, i) => [i]);

    beforeEach(() => {
        executed.length = 0;
        fetched.length = 0;
        reply = () => ({});
    });

    it('打开会话先设置日期格式；查询结果和影响行数', async () => {
        reply = (sql) =>
            sql.startsWith('SELECT')
                ? {
                      metaData: [
                          { name: 'ID', dbTypeName: 'NUMBER' },
                          { name: 'AT', dbTypeName: 'DATE' },
                      ],
                      rows: [['1', '2026-12-22 08:00:00']],
                  }
                : { rowsAffected: 3 };
        const session = await open();
        expect(executed[0].sql).toMatch(/^ALTER SESSION SET NLS_DATE_FORMAT/);
        expect(await session.query('SELECT id, at FROM t')).toEqual([
            {
                columns: [
                    { name: 'ID', kind: 'number' },
                    { name: 'AT', kind: 'time' },
                ],
                rows: [['1', '2026-12-22 08:00:00']],
            },
        ]);
        expect(await session.query('UPDATE t SET a = 1')).toEqual([
            { columns: [], rows: [], affectedRows: 3 },
        ]);
        expect(executed.at(-1)!.autoCommit).toBe(true);
        await session.close();
        expect(session.alive()).toBe(false);
    });

    it('SET TRANSACTION 之后不自动提交，COMMIT 之后恢复', async () => {
        const session = await open();
        await session.command('SET TRANSACTION READ WRITE');
        expect(executed.at(-1)!.autoCommit).toBe(false);
        expect(await session.inTransaction()).toBe(true);
        await session.command('UPDATE t SET a = 1');
        expect(executed.at(-1)!.autoCommit).toBe(false);
        await session.command('COMMIT');
        expect(await session.inTransaction()).toBe(false);
        await session.command('UPDATE t SET a = 2');
        expect(executed.at(-1)!.autoCommit).toBe(true);
        await session.close();
    });

    it('只读连接每条语句放在只读事务里，结束后回滚；plain 不套事务', async () => {
        reply = () => ({ metaData: [{ name: 'X', dbTypeName: 'NUMBER' }] });
        const session = await open({ readOnly: true });
        executed.length = 0;
        await session.query('SELECT 1 FROM dual');
        expect(executed.map((e) => e.sql)).toEqual([
            'SET TRANSACTION READ ONLY',
            'SELECT 1 FROM dual',
        ]);
        expect(fakeConnections.at(-1)!.rolledBack).toBe(1);
        expect(await session.inTransaction()).toBe(false);
        executed.length = 0;
        await session.query('SELECT 2 FROM dual', { plain: true });
        expect(executed.map((e) => e.sql)).toEqual(['SELECT 2 FROM dual']);
        await session.close();
    });

    it('取消：正在执行的语句以“查询已取消”结束，会话可以继续用', async () => {
        reply = (sql) =>
            sql === 'slow' ? { hang: true } : { rowsAffected: 1 };
        const session = await open();
        const slow = session.query('slow');
        await new Promise((resolve) => setImmediate(resolve));
        await session.cancel();
        await expect(slow).rejects.toMatchObject({
            message: '查询已取消',
            code: 'ECANCEL',
        });
        expect(await session.query('fast')).toEqual([
            { columns: [], rows: [], affectedRows: 1 },
        ]);
        await session.close();
    });

    it('游标按需分批取行，不设超时', async () => {
        reply = () => ({
            metaData: [{ name: 'ID', dbTypeName: 'NUMBER' }],
            rows: numbers(2500),
        });
        const session = await open();
        const cursor = await session.openCursor('SELECT id FROM t');
        expect(cursor.columns).toEqual([{ name: 'ID', kind: 'number' }]);
        const first = await cursor.read(1000);
        expect(first.rows).toHaveLength(1000);
        expect(first.done).toBe(false);
        expect(fakeConnections.at(-1)!.callTimeout).toBe(0);
        let total = first.rows.length;
        for (;;) {
            const page = await cursor.read(1000);
            total += page.rows.length;
            if (page.done) break;
        }
        expect(total).toBe(2500);
        expect(fetched).toEqual([1000, 1000, 1000]);
        expect(cursor.extraResults).toBe(0);
        await session.close();
    });

    it('PL/SQL 块返回的结果集显示第一个，其余计数；写语句给出影响行数', async () => {
        reply = (sql) =>
            sql.startsWith('BEGIN')
                ? { implicit: [[[1], [2]], [[3]], []] }
                : { rowsAffected: 4 };
        const session = await open();
        const block = await session.openCursor(
            'BEGIN OPEN :c FOR SELECT 1 FROM dual; END;'
        );
        expect(block.extraResults).toBe(2);
        expect(await block.read(1000)).toEqual({
            rows: [[1], [2]],
            done: true,
        });
        const update = await session.openCursor('UPDATE t SET a = 1');
        expect(await update.read(1000)).toEqual({ rows: [], done: true });
        expect(update.affectedRows).toBe(4);
        await session.close();
    });

    it('查询标签手动提交：先 SET TRANSACTION，写语句不自动提交', async () => {
        reply = () => ({ rowsAffected: 2 });
        const saved = drivers.oracle;
        drivers.oracle = fake;
        const tab = {
            owner: 9302,
            tabId: 'o1',
            databaseType: T,
            connection: { host: 'h', user: 'scott' },
        };
        try {
            const result = await query.executeQuery({
                ...tab,
                manualCommit: true,
                sql: 'UPDATE t SET a = 1;\nDELETE FROM t WHERE a = 2;',
            });
            expect(
                result.results.map(
                    (r: { affectedRows?: number }) => r.affectedRows
                )
            ).toEqual([2, 2]);
            expect(result.transaction.open).toBe(true);
            const sqls = executed.map((e) => e.sql);
            expect(sqls).toContain('SET TRANSACTION READ WRITE');
            expect(
                executed
                    .filter((e) => /^(UPDATE|DELETE)/.test(e.sql))
                    .every((e) => !e.autoCommit)
            ).toBe(true);
        } finally {
            await sessions.closeOwner(tab.owner);
            drivers.oracle = saved;
        }
    });

    it('执行计划：先清掉旧的，EXPLAIN PLAN 后读计划表，最后再清掉', async () => {
        reply = (sql) =>
            sql.startsWith('SELECT id, parent_id')
                ? {
                      metaData: [{ name: 'ID', dbTypeName: 'NUMBER' }],
                      rows: [
                          [
                              0,
                              null,
                              0,
                              'SELECT STATEMENT',
                              null,
                              null,
                              null,
                              3,
                              10,
                              100,
                              null,
                              null,
                          ],
                          [
                              1,
                              0,
                              1,
                              'TABLE ACCESS',
                              'FULL',
                              'SCOTT',
                              'EMP',
                              3,
                              10,
                              100,
                              null,
                              '"SAL">1000',
                          ],
                      ],
                  }
                : {};
        const saved = drivers.oracle;
        drivers.oracle = fake;
        const tab = {
            owner: 9303,
            tabId: 'x1',
            databaseType: T,
            connection: { host: 'h', user: 'scott' },
        };
        try {
            const result = await explainQuery({
                ...tab,
                sql: 'SELECT * FROM emp WHERE sal > 1000',
            });
            const sqls = executed.map((e) => e.sql);
            const clear =
                "DELETE FROM plan_table WHERE statement_id = 'DBDRAFT'";
            const at = sqls.indexOf(
                "EXPLAIN PLAN SET STATEMENT_ID = 'DBDRAFT' FOR SELECT * FROM emp WHERE sal > 1000"
            );
            expect(at).toBeGreaterThan(0);
            expect(sqls[at - 1]).toBe(clear);
            expect(sqls.at(-1)).toBe(clear);
            expect(result.root.label).toBe('SELECT STATEMENT');
            expect(result.root.children[0]).toMatchObject({
                label: 'TABLE ACCESS FULL',
                object: 'SCOTT.EMP',
                fullScan: true,
            });
            await expect(
                explainQuery({
                    ...tab,
                    sql: 'SELECT 1 FROM dual',
                    analyze: true,
                })
            ).rejects.toThrow('Oracle 不支持实际执行并分析');
        } finally {
            await sessions.closeOwner(tab.owner);
            drivers.oracle = saved;
        }
    });
});

describe('Oracle 语句拆分', () => {
    it('q 引号字符串、双引号标识符；反斜杠不转义', () => {
        expect(
            splitStatements(
                "SELECT q'[a;b']', 'x\\', \"c;d\" FROM t; SELECT 2 FROM dual;",
                T
            )
        ).toEqual([
            "SELECT q'[a;b']', 'x\\', \"c;d\" FROM t",
            'SELECT 2 FROM dual',
        ]);
    });

    it('存储过程到单独一行的“/”为止，保留结尾分号', () => {
        const proc =
            'CREATE OR REPLACE PROCEDURE p AS\nBEGIN\n  UPDATE t SET a = 1;\n  IF 1 = 1 THEN NULL; END IF;\nEND;';
        expect(splitStatements(`${proc}\n/\nSELECT 1 FROM dual`, T)).toEqual([
            proc,
            'SELECT 1 FROM dual',
        ]);
    });

    it('匿名块到匹配的 END 为止；END IF、END LOOP 不算', () => {
        const block =
            'DECLARE n NUMBER;\nBEGIN\n  FOR i IN 1..2 LOOP NULL; END LOOP;\n  SELECT CASE WHEN 1 = 1 THEN 1 END INTO n FROM dual;\n  BEGIN NULL; END;\nEND;';
        expect(
            splitStatements(`${block}\nUPDATE t SET a = ';'; COMMIT;`, T)
        ).toEqual([block, "UPDATE t SET a = ';'", 'COMMIT']);
    });

    it('界面找当前语句的拆分和主进程一致', () => {
        const sql =
            "BEGIN UPDATE t SET a = 1; END;\nSELECT q'{;}' FROM dual;\nCREATE FUNCTION f RETURN NUMBER IS BEGIN RETURN 1; END;\n/\nCOMMIT";
        expect(
            statementRanges(sql, DatabaseType.ORACLE).map((r) => r.text)
        ).toEqual(splitStatements(sql, T));
    });
});

describe('Oracle 只读检查', () => {
    it.each([
        ['SELECT * FROM t FETCH FIRST 10 ROWS ONLY', true],
        ['WITH c AS (SELECT 1 a FROM dual) SELECT * FROM c', true],
        ['SELECT * FROM t FOR UPDATE', false],
        ['UPDATE t SET a = 1', false],
        [
            'MERGE INTO t USING s ON (1 = 1) WHEN MATCHED THEN UPDATE SET a = 1',
            false,
        ],
        ['BEGIN NULL; END;', false],
        ['CALL p()', false],
    ])('%s → %s', (sql, readOnly) => {
        expect(isReadOnlyStatement(sql, T)).toBe(readOnly);
    });
});

describe('Oracle 执行方案和手动提交', () => {
    it('DDL 会自动提交，单独执行；数据修改和 PL/SQL 块放在事务里', () => {
        const plan = planWrite({
            sql: 'INSERT INTO t VALUES (1);\nCREATE TABLE u (id NUMBER);\nBEGIN UPDATE t SET a = 1; END;',
            databaseType: T,
        });
        expect(
            plan.groups.map(
                (g: { transactional: boolean; indexes: number[] }) => [
                    g.indexes,
                    g.transactional,
                ]
            )
        ).toEqual([
            [[0], true],
            [[1], false],
            [[2], true],
        ]);
    });

    it('SET TRANSACTION 开始事务；BEGIN、DECLARE 是 PL/SQL 块', () => {
        expect(manualKind('SET TRANSACTION READ WRITE', T)).toBe('begin');
        expect(manualKind('COMMIT', T)).toBe('end');
        expect(manualKind('ROLLBACK', T)).toBe('end');
        expect(manualKind('ROLLBACK TO SAVEPOINT s1', T)).toBe('control');
        expect(manualKind('SAVEPOINT s1', T)).toBe('control');
        expect(manualKind('BEGIN NULL; END;', T)).toBe('tx');
        expect(manualKind('DECLARE n NUMBER; BEGIN NULL; END;', T)).toBe('tx');
        expect(manualKind('TRUNCATE TABLE t', T)).toBe('implicit');
        expect(manualKind('SELECT 1 FROM dual', T)).toBe('read');
        expect(() =>
            planWrite({ sql: 'UPDATE t SET a = 1; COMMIT', databaseType: T })
        ).toThrow('事务控制');
    });

    it('执行计划用 EXPLAIN PLAN，不支持实际执行并分析', () => {
        expect(explainPrefix(T, false)).toBe(
            "EXPLAIN PLAN SET STATEMENT_ID = 'DBDRAFT' FOR "
        );
    });

    it('计划表按 id、parent_id 组成树，访问和过滤条件放在详情里', () => {
        const result = parsePlan(T, false, [
            [
                0,
                null,
                0,
                'SELECT STATEMENT',
                null,
                null,
                null,
                5,
                2,
                80,
                null,
                null,
            ],
            [1, 0, 1, 'NESTED LOOPS', null, null, null, 5, 2, 80, null, null],
            [
                2,
                1,
                2,
                'TABLE ACCESS',
                'FULL',
                'SCOTT',
                'DEPT',
                3,
                4,
                40,
                null,
                '"LOC"=\'X\'',
            ],
            [
                3,
                1,
                2,
                'INDEX',
                'UNIQUE SCAN',
                'SCOTT',
                'PK_EMP',
                0,
                1,
                null,
                '"E"."ID"=1',
                null,
            ],
        ]);
        expect(result.parseFailed).toBeUndefined();
        const loops = result.root.children[0];
        expect(loops.label).toBe('NESTED LOOPS');
        expect(loops.children[0]).toMatchObject({
            label: 'TABLE ACCESS FULL',
            fullScan: true,
            rows: 4,
            cost: 3,
        });
        expect(loops.children[0].details).toEqual(['过滤条件："LOC"=\'X\'']);
        expect(loops.children[1].fullScan).toBe(false);
        expect(loops.children[1].details[0]).toContain('访问条件');
        expect(result.raw).toContain('    TABLE ACCESS FULL SCOTT.DEPT');
    });
});

describe('Oracle 字面量、标识符和查询模板', () => {
    it('导出：双引号标识符、HEXTORAW、布尔写成 1/0', () => {
        expect(exportIdent('a"b', T)).toBe('"a""b"');
        expect(qualifiedTable('SCOTT.EMP', T)).toBe('"SCOTT"."EMP"');
        expect(sqlLiteral("it's\\", 'text', T)).toBe("'it''s\\'");
        expect(sqlLiteral(new Uint8Array([1, 255]), 'binary', T)).toBe(
            "HEXTORAW('01ff')"
        );
        expect(sqlLiteral(true, 'bool', T)).toBe('1');
    });

    it('列类型的写法', () => {
        expect(oraTypeText('VARCHAR2', 400, 100, 'C', null, null)).toBe(
            'VARCHAR2(100 CHAR)'
        );
        expect(oraTypeText('VARCHAR2', 20, 20, 'B', null, null)).toBe(
            'VARCHAR2(20)'
        );
        expect(oraTypeText('NVARCHAR2', 40, 20, 'C', null, null)).toBe(
            'NVARCHAR2(20)'
        );
        expect(oraTypeText('NUMBER', 22, 0, null, 10, 2)).toBe('NUMBER(10, 2)');
        expect(oraTypeText('NUMBER', 22, 0, null, 9, 0)).toBe('NUMBER(9)');
        expect(oraTypeText('NUMBER', 22, 0, null, null, 0)).toBe(
            'NUMBER(*, 0)'
        );
        expect(oraTypeText('NUMBER', 22, 0, null, null, null)).toBe('NUMBER');
        expect(oraTypeText('FLOAT', 22, 0, null, 126, null)).toBe('FLOAT');
        expect(oraTypeText('RAW', 16, 0, null, null, null)).toBe('RAW(16)');
    });

    it('界面：大写名字不加引号，表名写“模式.表”，取前 n 行用 FETCH FIRST', () => {
        const O = DatabaseType.ORACLE;
        expect(quoteIdent(O, 'EMP')).toBe('EMP');
        expect(quoteIdent(O, 'emp')).toBe('"emp"');
        expect(quoteIdent(O, 'SELECT')).toBe('"SELECT"');
        expect(oracleName('scott')).toBe('SCOTT');
        expect(oracleName('my table')).toBe('my table');
        expect(
            qualifiedName(O, { database: 'SCOTT', name: 'Order Items' })
        ).toBe('SCOTT."Order Items"');
        expect(selectFirst(O, 'SCOTT.EMP', 1000)).toBe(
            'SELECT * FROM SCOTT.EMP FETCH FIRST 1000 ROWS ONLY;'
        );
        expect(selectFirst(DatabaseType.SQL_SERVER, 'dbo.t', 10)).toBe(
            'SELECT TOP 10 * FROM dbo.t;'
        );
        expect(selectFirst(DatabaseType.MYSQL, 't', 10, ['a', 'b'])).toBe(
            'SELECT\n    a,\n    b\nFROM t\nLIMIT 10;'
        );
    });
});

// 用假的驱动代替真实连接，按语句里的系统视图返回预先准备的行。
let respond: (sql: string) => unknown[][] = () => [];
const seen: string[] = [];
const commands: string[] = [];
const fakeDriver = {
    openSession: async () => ({
        alive: () => true,
        inTransaction: async () => false,
        cancel: async () => {},
        query: async (sql: string) => {
            seen.push(sql);
            return [{ columns: [], rows: respond(sql) }];
        },
        command: async (sql: string) => {
            commands.push(sql);
        },
        close: async () => {},
    }),
};
const original = drivers.oracle;
const owner = 9301;
const connection = {
    host: 'h',
    port: 1521,
    user: 'scott',
    database: 'FREEPDB1',
};

describe('Oracle 对象树、建表语句和表数据编辑（假驱动）', () => {
    beforeAll(() => {
        drivers.oracle = fakeDriver;
    });
    afterAll(async () => {
        await sessions.closeOwner?.(owner);
        drivers.oracle = original;
    });

    it('第一层是模式，模式下面是表、视图、物化视图、存储过程和函数', async () => {
        respond = (sql) =>
            /FROM all_users/.test(sql)
                ? [['SCOTT'], ['HR']]
                : /FROM all_objects o/.test(sql)
                  ? [
                        ['EMP', 'TABLE', '员工', 14],
                        ['V_EMP', 'VIEW', null, null],
                        ['MV_EMP', 'MATERIALIZED VIEW', null, null],
                        ['P_FIX', 'PROCEDURE', null, null],
                        ['PKG', 'PACKAGE', null, null],
                        ['F_TOTAL', 'FUNCTION', null, null],
                    ]
                  : [];
        const schemas = await listChildren({
            owner,
            databaseType: T,
            connection,
            node: { kind: 'connection' },
        });
        expect(schemas).toEqual([
            { kind: 'database', name: 'SCOTT' },
            { kind: 'database', name: 'HR' },
        ]);
        const objects = await listChildren({
            owner,
            databaseType: T,
            connection,
            node: { kind: 'database', database: 'HR' },
        });
        expect(objects.map((o: { kind: string }) => o.kind)).toEqual([
            'table',
            'view',
            'materializedView',
            'procedure',
            'procedure',
            'function',
        ]);
        expect(objects[0]).toMatchObject({ comment: '员工', rows: 14 });
        expect(seen.at(-1)).toContain("o.owner = 'HR'");
    });

    it('表的列和索引', async () => {
        respond = (sql) =>
            /FROM all_tab_columns/.test(sql)
                ? [
                      ['ID', 'NUMBER', 22, 0, null, 10, 0, 'N', '编号', 1],
                      [
                          'NAME',
                          'VARCHAR2',
                          400,
                          100,
                          'C',
                          null,
                          null,
                          'Y',
                          null,
                          0,
                      ],
                  ]
                : /FROM all_indexes/.test(sql)
                  ? [
                        ['PK_EMP', 'UNIQUE', 'ID', 'P'],
                        ['IX_NAME', 'NONUNIQUE', 'NAME', null],
                    ]
                  : [];
        const children = await listChildren({
            owner,
            databaseType: T,
            connection,
            node: { kind: 'table', database: 'SCOTT', name: 'EMP' },
        });
        expect(children).toEqual([
            {
                kind: 'column',
                name: 'ID',
                detail: 'NUMBER(10)',
                notNull: true,
                primaryKey: true,
                comment: '编号',
            },
            {
                kind: 'column',
                name: 'NAME',
                detail: 'VARCHAR2(100 CHAR)',
                notNull: false,
                primaryKey: false,
                comment: undefined,
            },
            {
                kind: 'index',
                name: 'PK_EMP',
                unique: true,
                primaryKey: true,
                detail: '(ID)',
            },
            {
                kind: 'index',
                name: 'IX_NAME',
                unique: false,
                primaryKey: false,
                detail: '(NAME)',
            },
        ]);
    });

    it('建表语句用 DBMS_METADATA，附上单独的索引和注释', async () => {
        commands.length = 0;
        respond = (sql) => {
            if (/SELECT object_type FROM all_objects/.test(sql))
                return [['TABLE']];
            if (/GET_DDL\('TABLE'/.test(sql))
                return [['\n  CREATE TABLE "SCOTT"."EMP" ("ID" NUMBER(10));']];
            if (/SELECT i.index_name FROM all_indexes/.test(sql))
                return [['IX_NAME']];
            if (/GET_DDL\('INDEX', 'IX_NAME'/.test(sql))
                return [
                    [
                        'CREATE INDEX "SCOTT"."IX_NAME" ON "SCOTT"."EMP" ("NAME");',
                    ],
                ];
            if (/GET_DEPENDENT_DDL\('COMMENT'/.test(sql))
                return [['COMMENT ON TABLE "SCOTT"."EMP" IS \'员工\';']];
            return [];
        };
        const ddl = await objectDdl({
            owner,
            databaseType: T,
            connection,
            item: { kind: 'table', database: 'SCOTT', name: 'EMP' },
        });
        expect(ddl).toBe(
            [
                'CREATE TABLE "SCOTT"."EMP" ("ID" NUMBER(10));',
                'CREATE INDEX "SCOTT"."IX_NAME" ON "SCOTT"."EMP" ("NAME");',
                'COMMENT ON TABLE "SCOTT"."EMP" IS \'员工\';',
            ].join('\n\n')
        );
        expect(commands[0]).toContain('SQLTERMINATOR');
        respond = () => [];
        await expect(
            objectDdl({
                owner,
                databaseType: T,
                connection,
                item: { kind: 'view', database: 'SCOTT', name: 'NOPE' },
            })
        ).rejects.toThrow('找不到这个对象');
    });

    it('表数据编辑：主键定位，虚拟列和 GENERATED ALWAYS 只读，NUMBER 核对原值、时间不核对', async () => {
        respond = (sql) => {
            if (/SELECT object_type, owner FROM all_objects/.test(sql))
                return [['TABLE', 'SCOTT']];
            if (/FROM all_tab_cols/.test(sql))
                return [
                    ['ID', 'NUMBER', 'N', 'NO', 'ALWAYS'],
                    ['NAME', 'VARCHAR2', 'N', 'NO', null],
                    ['SAL', 'NUMBER', 'Y', 'NO', null],
                    ['HIRED', 'DATE', 'Y', 'NO', null],
                    ['TOTAL', 'NUMBER', 'Y', 'YES', null],
                    ['PHOTO', 'BLOB', 'Y', 'NO', null],
                ];
            if (/FROM all_indexes i/.test(sql))
                return [
                    ['PK_EMP', 1, 'ID'],
                    ['UK_NAME', 0, 'NAME'],
                ];
            return [];
        };
        const info = await tableEditInfo({
            owner,
            databaseType: T,
            connection,
            table: { database: 'SCOTT', name: 'EMP' },
        });
        expect(info.editable).toBe(true);
        expect(info.key).toEqual(['ID']);
        const readOnly = Object.fromEntries(
            info.columns.map((c: { name: string; readOnly?: string }) => [
                c.name,
                c.readOnly ?? '',
            ])
        );
        expect(readOnly.ID).toContain('标识列');
        expect(readOnly.TOTAL).toContain('虚拟列');
        expect(readOnly.PHOTO).toContain('不支持');
        expect(readOnly.NAME).toBe('');
        const statements = buildEditStatements({
            databaseType: T,
            table: { database: 'SCOTT', name: 'EMP' },
            info,
            changes: {
                updates: [
                    {
                        key: { ID: '5' },
                        old: {
                            NAME: "O'Neil",
                            SAL: '9.5',
                            HIRED: '2026-12-22 08:00:00',
                        },
                        set: { NAME: '张三', SAL: '10.25' },
                    },
                ],
                deletes: [{ key: { ID: 6 } }],
                inserts: [{ values: { NAME: '李四' } }, { values: {} }],
            },
        });
        expect(statements).toEqual([
            'DELETE FROM "SCOTT"."EMP" WHERE "ID" = 6',
            `UPDATE "SCOTT"."EMP" SET "NAME" = '张三', "SAL" = 10.25 WHERE "ID" = 5 AND "NAME" = 'O''Neil' AND "SAL" = 9.5`,
            `INSERT INTO "SCOTT"."EMP" ("NAME") VALUES ('李四')`,
            'INSERT INTO "SCOTT"."EMP" ("ID") VALUES (DEFAULT)',
        ]);
    });

    it('视图、物化视图不能编辑', async () => {
        respond = (sql) =>
            /FROM all_objects/.test(sql) ? [['VIEW', 'SCOTT']] : [];
        expect(
            await tableEditInfo({
                owner,
                databaseType: T,
                connection,
                table: { database: 'SCOTT', name: 'V_EMP' },
            })
        ).toMatchObject({ editable: false, reason: '视图不能编辑' });
        respond = (sql) =>
            /FROM all_objects/.test(sql)
                ? [['MATERIALIZED VIEW', 'SCOTT']]
                : [];
        expect(
            await tableEditInfo({
                owner,
                databaseType: T,
                connection,
                table: { database: 'SCOTT', name: 'MV_EMP' },
            })
        ).toMatchObject({ editable: false, reason: '物化视图不能编辑' });
    });
});
