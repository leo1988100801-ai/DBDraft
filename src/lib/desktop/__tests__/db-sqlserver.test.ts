import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { DatabaseType } from '@/lib/domain/database-type';
import { statementRanges } from '@/lib/desktop/query/sql-statements';
import { qualifiedName, quoteIdent } from '@/lib/desktop/query/sql-ident';

const require = createRequire(import.meta.url);
const {
    sqlserverKind,
    timeText,
    connectionConfig,
} = require('../../../../electron/db/drivers/sqlserver.cjs');
const { splitStatements } = require('../../../../electron/db/sql-split.cjs');
const { isReadOnlyStatement } = require('../../../../electron/db/readonly.cjs');
const {
    planWrite,
    manualKind,
} = require('../../../../electron/db/write-plan.cjs');
const { parsePlan } = require('../../../../electron/db/explain-parse.cjs');
const {
    explainPrefix,
    checkStatement,
} = require('../../../../electron/db/explain.cjs');
const { drivers } = require('../../../../electron/db/index.cjs');
const query = require('../../../../electron/db/query.cjs');
const sessions = require('../../../../electron/db/sessions.cjs');
const {
    listChildren,
    objectDdl,
    literal,
    ident,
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
} = require('../../../../electron/db/connection.cjs');

const T = 'sql_server';

describe('SQL Server 驱动的辅助函数', () => {
    it('列类型归类', () => {
        expect(sqlserverKind('IntN')).toBe('number');
        expect(sqlserverKind('DecimalN')).toBe('number');
        expect(sqlserverKind('BitN')).toBe('bool');
        expect(sqlserverKind('DateTime2')).toBe('time');
        expect(sqlserverKind('VarBinary')).toBe('binary');
        expect(sqlserverKind('NVarChar')).toBe('text');
        expect(sqlserverKind('UniqueIdentifier')).toBe('text');
    });

    it('时间按库里的值显示，不按本机时区换算', () => {
        const d = new Date(Date.UTC(2026, 11, 22, 8, 5, 3, 120));
        Object.defineProperty(d, 'nanosecondsDelta', { value: 0.0000045 });
        expect(timeText(d, 'DateTime2', 7)).toBe('2026-12-22 08:05:03.1200045');
        expect(timeText(d, 'DateTime2', 0)).toBe('2026-12-22 08:05:03');
        expect(timeText(d, 'DateTime', undefined)).toBe(
            '2026-12-22 08:05:03.120'
        );
        expect(timeText(d, 'SmallDateTime', undefined)).toBe(
            '2026-12-22 08:05:03'
        );
        expect(timeText(d, 'Date', undefined)).toBe('2026-12-22');
        expect(timeText(d, 'Time', 3)).toBe('08:05:03.120');
        expect(timeText(d, 'DateTimeOffset', 7)).toBe(
            '2026-12-22T08:05:03.120Z'
        );
    });

    it('连接参数：命名实例不带端口，SSL 决定是否加密', () => {
        const plain = connectionConfig({
            host: 'db.local',
            port: 14330,
            user: 'sa',
            password: 'p',
            database: 'shop',
        });
        expect(plain.server).toBe('db.local');
        expect(plain.options.port).toBe(14330);
        expect(plain.options.encrypt).toBe(false);
        expect(plain.options.requestTimeout).toBe(0);
        const named = connectionConfig({
            host: 'db.local\\SQLEXPRESS',
            user: 'sa',
            ssl: true,
        });
        expect(named.server).toBe('db.local');
        expect(named.options.instanceName).toBe('SQLEXPRESS');
        expect(named.options.port).toBeUndefined();
        expect(named.options.encrypt).toBe(true);
        expect(connectionConfig({ host: 'h' }).options.port).toBe(1433);
    });

    it('登录失败识别为用户名或密码错误，库不存在不算', () => {
        const target = { host: 'h', port: 1433 };
        const auth = explainNetworkError(
            Object.assign(new Error("Login failed for user 'sa'."), {
                code: 'ELOGIN',
            }),
            target
        );
        expect(auth.code).toBe('DB_AUTH_FAILED');
        const db = explainNetworkError(
            Object.assign(
                new Error(
                    'Cannot open database "x" requested by the login. The login failed.'
                ),
                { code: 'ELOGIN' }
            ),
            target
        );
        expect(db.code).toBe('ELOGIN');
    });

    it('端口没开时给出连接被拒绝，而不是笼统的套接字错误', async () => {
        const {
            openSession,
        } = require('../../../../electron/db/drivers/sqlserver.cjs');
        const error = await openSession({
            host: '127.0.0.1',
            port: 1,
            user: 'sa',
            password: 'x',
        }).catch((e: Error) => e);
        expect((error as { code?: string }).code).toBe('ECONNREFUSED');
        expect(
            explainNetworkError(error, { host: '127.0.0.1', port: 1 }).message
        ).toContain('拒绝');
    });

    it('打包时 Azure 依赖换成替身后 tedious 仍能加载', () => {
        const stub = require('../../../../electron/db/drivers/azure-stub.cjs');
        expect(stub.isTokenCredential({})).toBe(false);
        expect(() => new stub.DefaultAzureCredential()).toThrow(
            '不支持 Azure 登录'
        );
    });
});

// 模拟 tedious：按脚本逐步发出列信息、行和语句完成，支持暂停、取消和断线。
type Step =
    | { columns: [string, string, number?][] }
    | { row: unknown[] }
    | { done: number | undefined }
    | { error: Error }
    | { hang: true };
let script: (sql: string) => Step[] = () => [];
const batches: string[] = [];
const connections: FakeConnection[] = [];
let emittedRows = 0;

class FakeRequest extends EventEmitter {
    paused = false;
    constructor(
        public sql: string,
        public callback: (error?: Error) => void
    ) {
        super();
    }
    setTimeout() {}
    pause() {
        this.paused = true;
    }
    resume() {
        this.paused = false;
        this.emit('wake');
    }
}

class FakeConnection extends EventEmitter {
    transactionDescriptors = [Buffer.alloc(8)];
    cancelled = false;
    current: FakeRequest | null = null;
    constructor(public config: { server: string }) {
        super();
        connections.push(this);
    }
    connect(callback: (error?: Error) => void) {
        setImmediate(() => callback());
    }
    execSqlBatch(request: FakeRequest) {
        batches.push(request.sql);
        if (/^BEGIN TRAN/i.test(request.sql)) {
            this.transactionDescriptors.push(Buffer.alloc(8));
        } else if (/ROLLBACK|^COMMIT/i.test(request.sql)) {
            this.transactionDescriptors.length = 1;
        }
        this.current = request;
        this.cancelled = false;
        void this.play(request, script(request.sql));
    }
    async play(request: FakeRequest, steps: Step[]) {
        let metadata: {
            colName: string;
            type: { name: string };
            scale?: number;
        }[] = [];
        for (const step of steps) {
            await new Promise((resolve) => setImmediate(resolve));
            while (request.paused && !this.cancelled) {
                await new Promise((resolve) => request.once('wake', resolve));
            }
            if (this.cancelled) break;
            if ('hang' in step) {
                await new Promise((resolve) => request.once('wake', resolve));
                if (this.cancelled) break;
            } else if ('error' in step) {
                this.current = null;
                return request.callback(step.error);
            } else if ('columns' in step) {
                metadata = step.columns.map(([colName, name, scale]) => ({
                    colName,
                    type: { name },
                    scale,
                }));
                request.emit('columnMetadata', metadata);
            } else if ('row' in step) {
                emittedRows += 1;
                request.emit(
                    'row',
                    step.row.map((value, i) => ({
                        value,
                        metadata: metadata[i],
                    }))
                );
            } else {
                request.emit('done', step.done);
            }
        }
        this.current = null;
        request.callback(
            this.cancelled
                ? Object.assign(new Error('Canceled.'), { code: 'ECANCEL' })
                : undefined
        );
    }
    cancel() {
        this.cancelled = true;
        this.current?.emit('wake');
    }
    close() {
        setImmediate(() => this.emit('end'));
    }
}

function loadWithFakeTedious() {
    const driverPath =
        require.resolve('../../../../electron/db/drivers/sqlserver.cjs');
    const tediousPath = require.resolve('tedious', {
        paths: [path.dirname(driverPath)],
    });
    const savedTedious = require.cache[tediousPath];
    const savedDriver = require.cache[driverPath];
    require.cache[tediousPath] = {
        id: tediousPath,
        filename: tediousPath,
        loaded: true,
        exports: { Connection: FakeConnection, Request: FakeRequest },
    } as never;
    delete require.cache[driverPath];
    try {
        return require(driverPath);
    } finally {
        require.cache[tediousPath] = savedTedious;
        require.cache[driverPath] = savedDriver;
    }
}

describe('SQL Server 会话（模拟 tedious）', () => {
    const fake = loadWithFakeTedious();
    const open = (extra = {}) =>
        fake.openSession({ host: 'h', user: 'sa', password: 'p', ...extra });
    const rows = (n: number, from = 0): Step[] =>
        Array.from({ length: n }, (_, i) => ({ row: [from + i] }));

    beforeEach(() => {
        batches.length = 0;
        emittedRows = 0;
    });

    it('多个结果集和影响行数；时间按列的精度显示', async () => {
        script = () => [
            {
                columns: [
                    ['id', 'IntN'],
                    ['at', 'DateTime2', 3],
                ],
            },
            { row: [1, new Date(Date.UTC(2026, 0, 2, 3, 4, 5, 60))] },
            { done: 1 },
            { done: 3 },
            { columns: [['n', 'NVarChar']] },
            { done: 0 },
        ];
        const session = await open();
        const sets = await session.query('SELECT ...; UPDATE ...; SELECT ...');
        expect(sets).toEqual([
            {
                columns: [
                    { name: 'id', kind: 'number' },
                    { name: 'at', kind: 'time' },
                ],
                rows: [[1, '2026-01-02 03:04:05.060']],
            },
            { columns: [], rows: [], affectedRows: 3 },
            { columns: [{ name: 'n', kind: 'text' }], rows: [] },
        ]);
        await session.close();
        expect(session.alive()).toBe(false);
    });

    it('只读连接每条语句放在事务里执行后回滚；plain 不套事务', async () => {
        script = () => [{ done: undefined }];
        const session = await open({ readOnly: true });
        await session.query('SELECT 1');
        expect(batches).toEqual([
            'BEGIN TRANSACTION',
            'SELECT 1',
            'IF @@TRANCOUNT > 0 ROLLBACK',
        ]);
        expect(await session.inTransaction()).toBe(false);
        batches.length = 0;
        await session.query('SELECT 2', { plain: true });
        expect(batches).toEqual(['SELECT 2']);
        await session.close();
    });

    it('事务状态来自连接的事务描述符', async () => {
        script = () => [{ done: undefined }];
        const session = await open();
        expect(await session.inTransaction()).toBe(false);
        await session.command('BEGIN TRANSACTION');
        expect(await session.inTransaction()).toBe(true);
        await session.command('ROLLBACK');
        expect(await session.inTransaction()).toBe(false);
        await session.close();
    });

    it('取消：正在执行的语句以“查询已取消”结束，会话可以继续用；同时只能执行一条', async () => {
        script = (sql) => (sql === 'slow' ? [{ hang: true }] : [{ done: 2 }]);
        const session = await open();
        const slow = session.query('slow');
        await new Promise((resolve) => setImmediate(resolve));
        await expect(session.query('fast')).rejects.toThrow(
            '上一条语句还没有执行完'
        );
        await session.cancel();
        await expect(slow).rejects.toMatchObject({
            message: '查询已取消',
            code: 'ECANCEL',
        });
        expect(await session.query('fast')).toEqual([
            { columns: [], rows: [], affectedRows: 2 },
        ]);
        await session.close();
    });

    it('数据库报错时错误码是错误号', async () => {
        script = () => [
            {
                error: Object.assign(new Error("Invalid object name 't'."), {
                    code: 'EREQUEST',
                    number: 208,
                }),
            },
        ];
        const session = await open();
        await expect(session.query('SELECT * FROM t')).rejects.toMatchObject({
            code: '208',
        });
        await session.close();
    });

    it('连接断开时正在执行的语句报断开，会话不再可用', async () => {
        script = () => [{ hang: true }];
        const session = await open();
        const pending = session.query('slow');
        await new Promise((resolve) => setImmediate(resolve));
        connections.at(-1)!.emit('error', new Error('socket hang up'));
        await expect(pending).rejects.toThrow('连接已断开');
        expect(session.alive()).toBe(false);
        await expect(session.query('SELECT 1')).rejects.toThrow('连接已断开');
    });

    it('游标分批读取：缓冲满了暂停接收，只取第一个结果集', async () => {
        script = () => [
            { columns: [['id', 'IntN']] },
            ...rows(5000),
            { done: 5000 },
            { columns: [['x', 'IntN']] },
            ...rows(3, 9000),
            { done: 3 },
        ];
        const session = await open();
        const cursor = await session.openCursor('SELECT ...');
        const first = await cursor.read(1000);
        expect(first.rows).toHaveLength(1000);
        expect(first.rows[0]).toEqual([0]);
        expect(first.done).toBe(false);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(emittedRows).toBe(1000 + 2000);
        let total = first.rows.length;
        let last: unknown[] = [];
        for (;;) {
            const page = await cursor.read(1000);
            total += page.rows.length;
            if (page.rows.length) last = page.rows.at(-1);
            if (page.done) break;
        }
        expect(total).toBe(5000);
        expect(last).toEqual([4999]);
        expect(cursor.columns).toEqual([{ name: 'id', kind: 'number' }]);
        expect(cursor.extraResults).toBe(1);
        await session.close();
    });

    it('查询标签：存储过程多出来的结果集计数；GO 分开的批次逐条执行', async () => {
        script = (sql) =>
            sql.startsWith('EXEC')
                ? [
                      { columns: [['a', 'IntN']] },
                      { row: [1] },
                      { done: 1 },
                      { columns: [['b', 'IntN']] },
                      { done: 0 },
                      { columns: [['c', 'IntN']] },
                      { done: 0 },
                  ]
                : [{ done: 2 }];
        const saved = drivers.sql_server;
        drivers.sql_server = fake;
        const tab = {
            owner: 9202,
            tabId: 'm1',
            databaseType: T,
            connection: { host: 'h', user: 'sa' },
        };
        try {
            const result = await query.executeQuery({
                ...tab,
                manualCommit: true,
                sql: 'EXEC p\nGO\nUPDATE t SET a = 1',
            });
            expect(result.results[0]).toMatchObject({
                rows: [[1]],
                done: true,
                extraResults: 2,
            });
            expect(result.results[1].affectedRows).toBe(2);
            expect(result.transaction.open).toBe(true);
            expect(batches).toContain('BEGIN TRANSACTION');
        } finally {
            await sessions.closeOwner(tab.owner);
            drivers.sql_server = saved;
        }
    });

    it('游标中途关闭会取消语句；写语句的游标给出影响行数', async () => {
        script = (sql) =>
            sql === 'big'
                ? [{ columns: [['id', 'IntN']] }, ...rows(5000)]
                : [{ done: 4 }];
        const session = await open();
        const cursor = await session.openCursor('big');
        await cursor.read(10);
        await cursor.close();
        expect(emittedRows).toBeLessThan(5000);
        const update = await session.openCursor('UPDATE t SET a = 1');
        const page = await update.read(1000);
        expect(page).toEqual({ rows: [], done: true });
        expect(update.affectedRows).toBe(4);
        await session.close();
    });
});

describe('SQL Server 语句拆分', () => {
    it('方括号标识符、N 字符串、反斜杠不转义', () => {
        expect(
            splitStatements("SELECT [a;b], N'x;y\\' FROM [t]]1]; SELECT 2", T)
        ).toEqual(["SELECT [a;b], N'x;y\\' FROM [t]]1]", 'SELECT 2']);
    });

    it('单独一行的 GO 分批次', () => {
        expect(
            splitStatements(
                'SELECT 1\nGO\nSELECT 2\n  go 2 -- 注释\nSELECT 3',
                T
            )
        ).toEqual(['SELECT 1', 'SELECT 2', 'SELECT 3']);
        expect(splitStatements('SELECT good\nFROM t', T)).toEqual([
            'SELECT good\nFROM t',
        ]);
    });

    it('存储过程一直到 GO；BEGIN ... END、CASE ... END 里的分号不拆', () => {
        const proc =
            'CREATE OR ALTER PROCEDURE p AS\nBEGIN\n  UPDATE t SET a = 1;\n  DELETE FROM t;\nEND;\nSELECT 9';
        expect(splitStatements(`${proc}\nGO\nSELECT 1`, T)).toEqual([
            proc,
            'SELECT 1',
        ]);
        expect(
            splitStatements(
                "IF 1 = 1 BEGIN UPDATE t SET a = 1; DELETE FROM t; END; SELECT CASE WHEN a = ';' THEN 1 END FROM t; BEGIN TRAN; COMMIT",
                T
            )
        ).toEqual([
            'IF 1 = 1 BEGIN UPDATE t SET a = 1; DELETE FROM t; END',
            "SELECT CASE WHEN a = ';' THEN 1 END FROM t",
            'BEGIN TRAN',
            'COMMIT',
        ]);
    });

    it('界面找当前语句的拆分和主进程一致', () => {
        const sql =
            'CREATE PROCEDURE p AS BEGIN SELECT 1; SELECT 2; END\nGO\nSELECT [x;y] FROM t; SELECT 3';
        expect(
            statementRanges(sql, DatabaseType.SQL_SERVER).map((r) => r.text)
        ).toEqual(splitStatements(sql, T));
        const lite =
            'CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE t SET a = 1; END; SELECT [a;b] FROM t';
        expect(
            statementRanges(lite, DatabaseType.SQLITE).map((r) => r.text)
        ).toEqual(splitStatements(lite, 'sqlite'));
    });
});

describe('SQL Server 只读检查', () => {
    it.each([
        ['SELECT TOP 10 * FROM [dbo].[t] WITH (NOLOCK)', true],
        ['WITH c AS (SELECT 1 a) SELECT * FROM c', true],
        ['SELECT * FROM t FOR JSON PATH', true],
        ['SELECT a INTO new_t FROM t', false],
        ['UPDATE t SET a = 1', false],
        ['EXEC sp_who', false],
        ['sp_who', false],
        ["SELECT * FROM OPENQUERY(srv, 'DELETE FROM t')", false],
        ['WAITFOR DELAY "00:00:10"', false],
        ['DBCC CHECKDB', false],
    ])('%s → %s', (sql, readOnly) => {
        expect(isReadOnlyStatement(sql, T)).toBe(readOnly);
    });
});

describe('SQL Server 执行方案和手动提交', () => {
    it('数据修改和 DDL 在一个事务里，建库、备份单独执行', () => {
        const plan = planWrite({
            sql: 'CREATE TABLE t (id int);\nINSERT INTO t VALUES (1);\nCREATE DATABASE x',
            databaseType: T,
        });
        expect(
            plan.groups.map((g: { transactional: boolean }) => g.transactional)
        ).toEqual([true, false]);
        expect(plan.groups[0].indexes).toEqual([0, 1]);
        expect(manualKind("BACKUP DATABASE x TO DISK = N'a.bak'", T)).toBe(
            'single'
        );
    });

    it('BEGIN TRAN 是事务控制，BEGIN TRY、BEGIN ... END 是语句块', () => {
        expect(manualKind('BEGIN TRAN', T)).toBe('begin');
        expect(manualKind('BEGIN TRANSACTION t1', T)).toBe('begin');
        expect(manualKind('COMMIT TRANSACTION', T)).toBe('end');
        expect(manualKind('ROLLBACK', T)).toBe('end');
        expect(manualKind('SAVE TRANSACTION s1', T)).toBe('control');
        expect(manualKind('BEGIN TRY UPDATE t SET a = 1; END TRY', T)).toBe(
            'tx'
        );
        expect(manualKind('BEGIN UPDATE t SET a = 1; END', T)).toBe('tx');
        expect(manualKind('SELECT 1', T)).toBe('read');
        expect(() =>
            planWrite({
                sql: 'BEGIN TRAN; UPDATE t SET a = 1',
                databaseType: T,
            })
        ).toThrow('事务控制');
        expect(
            planWrite({
                sql: 'IF 1 = 1 BEGIN UPDATE t SET a = 1; END',
                databaseType: T,
            }).groups[0].transactional
        ).toBe(true);
    });
});

describe('SQL Server 执行计划', () => {
    it('只看计划不加前缀，实际执行打开 STATISTICS PROFILE', () => {
        expect(explainPrefix(T, false)).toBe('');
        expect(explainPrefix(T, true)).toContain('STATISTICS PROFILE ON');
        expect(checkStatement('SELECT * FROM t', T, true)).toBe(
            'SELECT * FROM t'
        );
        expect(() => checkStatement('DELETE FROM t', T, true)).toThrow(
            '只能用于查询'
        );
    });

    // StmtText, StmtId, NodeId, Parent, PhysicalOp, LogicalOp, Argument, DefinedValues,
    // EstimateRows, EstimateIO, EstimateCPU, AvgRowSize, TotalSubtreeCost, OutputList,
    // Warnings, Type, Parallel, EstimateExecutions
    const row = (
        nodeId: number,
        parent: number,
        op: string | null,
        logical: string | null,
        argument: string | null,
        rows: number,
        cost: number,
        type = 'PLAN_ROW'
    ) => [
        op ? `|--${op}` : 'SELECT * FROM t JOIN u ON u.id = t.uid',
        1,
        nodeId,
        parent,
        op,
        logical,
        argument,
        null,
        rows,
        0,
        0,
        10,
        cost,
        null,
        null,
        type,
        0,
        1,
    ];
    const plan = [
        row(1, 0, null, null, null, 50, 0.5, 'SELECT'),
        row(
            2,
            1,
            'Nested Loops',
            'Inner Join',
            'OUTER REFERENCES:([t].[uid])',
            50,
            0.5
        ),
        row(
            3,
            2,
            'Clustered Index Scan',
            'Clustered Index Scan',
            'OBJECT:([shop].[dbo].[t].[PK_t])',
            50,
            0.2
        ),
        row(
            4,
            2,
            'Index Seek',
            'Index Seek',
            'OBJECT:([shop].[dbo].[u].[IX_u]), SEEK:([u].[id]=[t].[uid]) ORDERED FORWARD',
            1,
            0.01
        ),
    ];

    it('SHOWPLAN_ALL 按 NodeId、Parent 组成树，聚集索引扫描标为全表扫描', () => {
        const result = parsePlan(T, false, plan);
        expect(result.parseFailed).toBeUndefined();
        const root = result.root;
        expect(root.label).toBe('Nested Loops（Inner Join）');
        expect(root.children.map((c: { label: string }) => c.label)).toEqual([
            'Clustered Index Scan',
            'Index Seek',
        ]);
        expect(root.children[0].fullScan).toBe(true);
        expect(root.children[0].object).toBe('[shop].[dbo].[t].[PK_t]');
        expect(root.children[1].fullScan).toBe(false);
        expect(root.children[1].details[0]).toContain('SEEK');
        expect(root.rows).toBe(50);
        expect(root.cost).toBe(0.5);
    });

    it('STATISTICS PROFILE 前面两列是实际行数和执行次数', () => {
        const actual = plan.map((r, i) =>
            [
                [50, 1],
                [48, 1],
                [48, 1],
                [0, 0],
            ][i].concat(r as never[])
        );
        const root = parsePlan(T, true, actual).root;
        expect(root.actualRows).toBe(48);
        expect(root.loops).toBe(1);
        expect(root.children[1].neverExecuted).toBe(true);
    });
});

describe('SQL Server 字面量和标识符', () => {
    it('对象树、导出、表数据编辑都用方括号和 N 字符串', () => {
        expect(ident(T, 'a]b')).toBe('[a]]b]');
        expect(literal(T, "张'三\\")).toBe("N'张''三\\'");
        expect(exportIdent('a]b', T)).toBe('[a]]b]');
        expect(qualifiedTable('dbo.orders', T)).toBe('[dbo].[orders]');
        expect(qualifiedTable('[dbo].[order items]', T)).toBe(
            '[dbo].[order items]'
        );
        expect(sqlLiteral("it's\n中文", 'text', T)).toBe("N'it''s\n中文'");
        expect(sqlLiteral(true, 'bool', T)).toBe('1');
        expect(sqlLiteral(new Uint8Array([1, 255]), 'binary', T)).toBe(
            '0x01ff'
        );
    });

    it('界面生成的表名总是带模式，别的库带库名', () => {
        expect(quoteIdent(DatabaseType.SQL_SERVER, 'select')).toBe('[select]');
        expect(quoteIdent(DatabaseType.SQL_SERVER, 'orders')).toBe('orders');
        expect(
            qualifiedName(DatabaseType.SQL_SERVER, { name: 'orders' }, 'shop')
        ).toBe('dbo.orders');
        expect(
            qualifiedName(
                DatabaseType.SQL_SERVER,
                { database: 'crm', schema: 'sales', name: 'order items' },
                'shop'
            )
        ).toBe('crm.sales.[order items]');
    });
});

// 用假的驱动代替真实连接，按语句里的系统视图返回预先准备的行。
type Responder = (sql: string) => unknown[][];
let respond: Responder = () => [];
const seen: string[] = [];
const fakeDriver = {
    openSession: async () => ({
        alive: () => true,
        inTransaction: async () => false,
        cancel: async () => {},
        query: async (sql: string) => {
            seen.push(sql);
            return [{ columns: [], rows: respond(sql) }];
        },
        command: async () => {},
        close: async () => {},
    }),
};
const original = drivers.sql_server;
const owner = 9201;
const connection = { host: 'h', port: 1433, user: 'sa', database: 'shop' };

describe('SQL Server 对象树、建表语句和表数据编辑（假驱动）', () => {
    beforeAll(() => {
        drivers.sql_server = fakeDriver;
    });
    afterAll(async () => {
        await sessions.closeOwner?.(owner);
        drivers.sql_server = original;
    });

    it('库下面是模式，模式下面是表、视图、存储过程和函数', async () => {
        respond = (sql) =>
            /FROM sys\.schemas/.test(sql)
                ? [['dbo'], ['sales']]
                : /FROM sys\.objects/.test(sql)
                  ? [
                        ['orders', 'U', '订单', 1200],
                        ['v_orders', 'V', null, null],
                        ['p_fix', 'P', null, null],
                        ['f_total', 'IF', null, null],
                    ]
                  : [];
        const schemas = await listChildren({
            owner,
            databaseType: T,
            connection,
            node: { kind: 'database', database: 'shop' },
        });
        expect(schemas).toEqual([
            { kind: 'schema', name: 'dbo' },
            { kind: 'schema', name: 'sales' },
        ]);
        const objects = await listChildren({
            owner,
            databaseType: T,
            connection,
            node: { kind: 'schema', database: 'shop', schema: 'sales' },
        });
        expect(objects.map((o: { kind: string }) => o.kind)).toEqual([
            'table',
            'view',
            'procedure',
            'function',
        ]);
        expect(objects[0]).toMatchObject({ comment: '订单', rows: 1200 });
        expect(seen.at(-1)).toContain("SCHEMA_ID(N'sales')");
    });

    it('表的建表语句：标识列、默认值、计算列、主键、索引、外键、检查约束和注释', async () => {
        respond = (sql) => {
            if (/sys\.identity_columns/.test(sql))
                return [
                    [
                        'id',
                        'int',
                        4,
                        10,
                        0,
                        false,
                        true,
                        '1',
                        '1',
                        null,
                        null,
                        null,
                        null,
                        '编号',
                    ],
                    [
                        'name',
                        'nvarchar',
                        200,
                        0,
                        0,
                        false,
                        false,
                        null,
                        null,
                        null,
                        null,
                        'DF_name',
                        "(N'')",
                        null,
                    ],
                    [
                        'price',
                        'decimal',
                        9,
                        10,
                        2,
                        true,
                        false,
                        null,
                        null,
                        null,
                        null,
                        null,
                        null,
                        null,
                    ],
                    [
                        'total',
                        'decimal',
                        17,
                        38,
                        2,
                        true,
                        false,
                        null,
                        null,
                        '([price]*(2))',
                        true,
                        null,
                        null,
                        null,
                    ],
                    [
                        'memo',
                        'varchar',
                        -1,
                        0,
                        0,
                        true,
                        false,
                        null,
                        null,
                        null,
                        null,
                        null,
                        null,
                        null,
                    ],
                ];
            if (/FROM sys\.index_columns/.test(sql))
                return [
                    [1, 'id', false, false],
                    [2, 'name', true, false],
                    [2, 'price', false, true],
                ];
            if (/FROM sys\.indexes/.test(sql))
                return [
                    [1, 'PK_orders', true, true, false, 'CLUSTERED', null],
                    [
                        2,
                        'IX_name',
                        false,
                        false,
                        false,
                        'NONCLUSTERED',
                        '([price]>(0))',
                    ],
                ];
            if (/sys\.check_constraints/.test(sql))
                return [['CK_price', '([price]>=(0))']];
            if (/sys\.foreign_keys/.test(sql))
                return [
                    [
                        'FK_cust',
                        'dbo',
                        'customers',
                        'CASCADE',
                        'NO_ACTION',
                        'name',
                        'name',
                    ],
                ];
            if (/minor_id = 0/.test(sql)) return [['订单表']];
            return [];
        };
        const ddl = await objectDdl({
            owner,
            databaseType: T,
            connection,
            item: {
                kind: 'table',
                database: 'shop',
                schema: 'dbo',
                name: 'orders',
            },
        });
        expect(ddl).toContain('CREATE TABLE [dbo].[orders] (');
        expect(ddl).toContain('[id] int IDENTITY(1, 1) NOT NULL');
        expect(ddl).toContain(
            "[name] nvarchar(100) NOT NULL CONSTRAINT [DF_name] DEFAULT (N'')"
        );
        expect(ddl).toContain('[price] decimal(10, 2) NULL');
        expect(ddl).toContain('[total] AS ([price]*(2)) PERSISTED');
        expect(ddl).toContain('[memo] varchar(max) NULL');
        expect(ddl).toContain(
            'CONSTRAINT [PK_orders] PRIMARY KEY CLUSTERED ([id])'
        );
        expect(ddl).toContain('CONSTRAINT [CK_price] CHECK ([price]>=(0))');
        expect(ddl).toContain(
            'CREATE NONCLUSTERED INDEX [IX_name] ON [dbo].[orders] ([name] DESC) INCLUDE ([price]) WHERE ([price]>(0));'
        );
        expect(ddl).toContain(
            'ALTER TABLE [dbo].[orders] ADD CONSTRAINT [FK_cust] FOREIGN KEY ([name]) REFERENCES [dbo].[customers] ([name]) ON DELETE CASCADE;'
        );
        expect(ddl).toContain(
            "EXEC sys.sp_addextendedproperty N'MS_Description', N'订单表', N'SCHEMA', N'dbo', N'TABLE', N'orders';"
        );
        expect(ddl).toContain("N'TABLE', N'orders', N'COLUMN', N'id';");
    });

    it('视图、存储过程取定义；加密的给出说明', async () => {
        respond = () => [['CREATE VIEW v AS SELECT 1 AS a']];
        expect(
            await objectDdl({
                owner,
                databaseType: T,
                connection,
                item: {
                    kind: 'view',
                    database: 'shop',
                    schema: 'dbo',
                    name: 'v',
                },
            })
        ).toBe('CREATE VIEW v AS SELECT 1 AS a');
        respond = () => [[null]];
        await expect(
            objectDdl({
                owner,
                databaseType: T,
                connection,
                item: {
                    kind: 'procedure',
                    database: 'shop',
                    schema: 'dbo',
                    name: 'p',
                },
            })
        ).rejects.toThrow('加密');
    });

    it('表数据编辑：主键定位，标识列和计算列只读，时间和小数不核对原值', async () => {
        respond = (sql) => {
            if (/FROM sys\.objects/.test(sql)) return [['U', 'dbo', 77]];
            if (/FROM sys\.columns c WHERE/.test(sql))
                return [
                    ['id', 'int', false, true, false],
                    ['name', 'nvarchar', false, false, false],
                    ['price', 'decimal', true, false, false],
                    ['at', 'datetime2', true, false, false],
                    ['total', 'decimal', true, false, true],
                    ['ver', 'timestamp', false, false, false],
                ];
            if (/FROM sys\.indexes i/.test(sql))
                return [
                    [1, true, 'id'],
                    [2, false, 'name'],
                ];
            return [];
        };
        const info = await tableEditInfo({
            owner,
            databaseType: T,
            connection,
            table: { schema: 'dbo', name: 'orders' },
        });
        expect(info.editable).toBe(true);
        expect(info.key).toEqual(['id']);
        const readOnly = Object.fromEntries(
            info.columns.map((c: { name: string; readOnly?: string }) => [
                c.name,
                c.readOnly ?? '',
            ])
        );
        expect(readOnly.id).toContain('IDENTITY');
        expect(readOnly.total).toContain('计算列');
        expect(readOnly.ver).toContain('不支持');
        const statements = buildEditStatements({
            databaseType: T,
            table: { schema: 'dbo', name: 'orders' },
            info,
            changes: {
                updates: [
                    {
                        key: { id: '5' },
                        old: {
                            name: "O'Neil",
                            price: 9.5,
                            at: '2026-12-22 08:00:00.0000000',
                        },
                        set: {
                            name: '张三',
                            price: '10.25',
                            at: '2026-12-23 09:00:00',
                        },
                    },
                ],
                deletes: [{ key: { id: 6 } }],
                inserts: [{ values: { name: '李四' } }, { values: {} }],
            },
        });
        expect(statements).toEqual([
            'DELETE FROM [dbo].[orders] WHERE [id] = 6',
            "UPDATE [dbo].[orders] SET [name] = N'张三', [price] = 10.25, [at] = N'2026-12-23 09:00:00' WHERE [id] = 5 AND [name] = N'O''Neil'",
            "INSERT INTO [dbo].[orders] ([name]) VALUES (N'李四')",
            'INSERT INTO [dbo].[orders] DEFAULT VALUES',
        ]);
    });

    it('视图不能编辑', async () => {
        respond = (sql) =>
            /FROM sys\.objects/.test(sql) ? [['V', 'dbo', 8]] : [];
        const info = await tableEditInfo({
            owner,
            databaseType: T,
            connection,
            table: { schema: 'dbo', name: 'v' },
        });
        expect(info).toMatchObject({ editable: false, reason: '视图不能编辑' });
    });
});
