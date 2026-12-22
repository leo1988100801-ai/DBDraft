import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getSQLiteQuery } from '@/lib/data/import-metadata/scripts/sqlite-script';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { openSession } = require('../../../../electron/db/drivers/sqlite.cjs');
const { splitStatements } = require('../../../../electron/db/sql-split.cjs');
const { isReadOnlyStatement } = require('../../../../electron/db/readonly.cjs');
const {
    planWrite,
    manualKind,
} = require('../../../../electron/db/write-plan.cjs');
const { parsePlan } = require('../../../../electron/db/explain-parse.cjs');
const { checkStatement } = require('../../../../electron/db/explain.cjs');
const {
    normalizeConnection,
} = require('../../../../electron/db/connection.cjs');
const query = require('../../../../electron/db/query.cjs');
const sessions = require('../../../../electron/db/sessions.cjs');
const {
    listChildren,
    objectDdl,
} = require('../../../../electron/db/catalog.cjs');
const {
    tableEditInfo,
    buildEditStatements,
    executeTableEdit,
} = require('../../../../electron/db/table-edit.cjs');
const { sqlLiteral } = require('../../../../electron/db/export/formats.cjs');
const { fetchMetadata } = require('../../../../electron/db/index.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbdraft-sqlite-'));
const file = path.join(dir, 'test.db');
const owner = 9101;
const databaseType = 'sqlite';
const connection = { host: file };

const seed = () => {
    const db = new DatabaseSync(file);
    db.exec(`
CREATE TABLE dept (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE emp (
    id INTEGER PRIMARY KEY,
    dept_id INTEGER REFERENCES dept(id),
    name TEXT,
    salary REAL,
    photo BLOB,
    big INTEGER,
    full_name TEXT GENERATED ALWAYS AS (name || '!') VIRTUAL
);
CREATE INDEX emp_dept ON emp(dept_id);
CREATE VIEW emp_v AS SELECT id, name FROM emp;
CREATE TABLE nokey (a TEXT, b TEXT);
CREATE TABLE seq_t (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT);
INSERT INTO seq_t (v) VALUES ('a');
CREATE TABLE pair (a INTEGER, b INTEGER, PRIMARY KEY (a, b));
INSERT INTO dept VALUES (1, '研发'), (2, '销售');
WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 2500)
INSERT INTO emp (id, dept_id, name, salary, photo, big)
SELECT x, 1 + x % 2, 'n' || x, x * 1.5, x'0102', 9007199254740993 FROM c;
`);
    db.close();
};

const count = (sql: string) => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
        return db.prepare(sql).get() as Record<string, unknown>;
    } finally {
        db.close();
    }
};

beforeAll(seed);
afterAll(async () => {
    await sessions.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('SQLite 驱动', () => {
    it('查询、分批读取、类型和大整数', async () => {
        const s = await openSession(connection);
        try {
            const [set] = await s.query('SELECT * FROM emp WHERE id = 1');
            expect(set.columns.map((c: { kind: string }) => c.kind)).toEqual([
                'number',
                'number',
                'text',
                'number',
                'binary',
                'number',
                'text',
            ]);
            expect(set.rows[0][5]).toBe('9007199254740993');
            const cursor = await s.openCursor('SELECT id FROM emp');
            const first = await cursor.read(1000);
            expect(first.rows).toHaveLength(1000);
            expect(first.done).toBe(false);
            let total = first.rows.length;
            for (;;) {
                const next = await cursor.read(1000);
                total += next.rows.length;
                if (next.done) break;
            }
            expect(total).toBe(2500);
            const write = await s.openCursor(
                'UPDATE emp SET name = name WHERE id <= 3'
            );
            expect(write.affectedRows).toBe(3);
            expect(write.columns).toEqual([]);
        } finally {
            await s.close();
        }
    });

    it('取消结束执行进程，下次自动重开；事务里取消时回滚', async () => {
        const s = await openSession(connection);
        const lost: string[] = [];
        s.onTransactionLost = (reason: string) => lost.push(reason);
        try {
            await s.command('BEGIN');
            await s.query("UPDATE dept SET name = '改过' WHERE id = 1");
            expect(await s.inTransaction()).toBe(true);
            const slow = s.query(
                'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c'
            );
            await new Promise((r) => setTimeout(r, 200));
            await s.cancel();
            await expect(slow).rejects.toThrow('查询已取消');
            expect(s.alive()).toBe(true);
            expect(lost).toHaveLength(1);
            const [set] = await s.query('SELECT name FROM dept WHERE id = 1');
            expect(set.rows).toEqual([['研发']]);
            expect(await s.inTransaction()).toBe(false);
        } finally {
            await s.close();
        }
    });

    it('只读连接拒绝写操作和改设置，放行查结构的 PRAGMA', async () => {
        const s = await openSession({ ...connection, readOnly: true });
        try {
            await expect(
                s.query("UPDATE dept SET name = 'x' WHERE id = 1")
            ).rejects.toThrow('只读连接不能执行写操作');
            await expect(s.query('PRAGMA user_version = 3')).rejects.toThrow(
                '只读连接不能执行写操作'
            );
            await expect(s.query('CREATE TABLE z (a)')).rejects.toThrow(
                '只读连接不能执行写操作'
            );
            const [info] = await s.query('PRAGMA table_info(dept)');
            expect(info.rows).toHaveLength(2);
        } finally {
            await s.close();
        }
        expect(count('SELECT name FROM dept WHERE id = 1')).toEqual({
            name: '研发',
        });
    });

    it('文件不存在时报错，不新建文件', async () => {
        const missing = path.join(dir, 'missing.db');
        await expect(openSession({ host: missing })).rejects.toThrow(
            '找不到数据库文件'
        );
        expect(fs.existsSync(missing)).toBe(false);
    });

    it('文件路径只去掉首尾空白和引号', () => {
        expect(
            normalizeConnection({ host: '  "C:\\数据\\a b.db"  ' }, 'sqlite')
                .host
        ).toBe('C:\\数据\\a b.db');
        expect(normalizeConnection({ host: '' }, 'sqlite').host).toBe('');
    });
});

describe('SQLite 语句处理', () => {
    it('拆分：反斜杠不是转义符，[标识符]，触发器体里的分号', () => {
        expect(
            splitStatements(
                "SELECT 'a\\'; SELECT [x;y] FROM t; CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE t SET a = 1; DELETE FROM u; END; SELECT 2",
                'sqlite'
            )
        ).toEqual([
            "SELECT 'a\\'",
            'SELECT [x;y] FROM t',
            'CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE t SET a = 1; DELETE FROM u; END',
            'SELECT 2',
        ]);
    });

    it('只读检查', () => {
        for (const sql of [
            'SELECT * FROM t',
            'PRAGMA table_info(t)',
            'PRAGMA user_version',
            'EXPLAIN QUERY PLAN SELECT * FROM t',
        ]) {
            expect(isReadOnlyStatement(sql, 'sqlite'), sql).toBe(true);
        }
        for (const sql of [
            'INSERT INTO t VALUES (1)',
            'PRAGMA user_version = 3',
            'PRAGMA journal_mode(WAL)',
            "ATTACH 'x.db' AS x",
            'VACUUM',
            'REPLACE INTO t VALUES (1)',
        ]) {
            expect(isReadOnlyStatement(sql, 'sqlite'), sql).toBe(false);
        }
    });

    it('写入方案：DDL 也在事务里，VACUUM 单独执行', () => {
        const plan = planWrite({
            databaseType,
            sql: 'CREATE TABLE a (x); INSERT INTO a VALUES (1); VACUUM',
        });
        expect(
            plan.groups.map((g: { transactional: boolean }) => g.transactional)
        ).toEqual([true, false]);
        expect(plan.groups[0].indexes).toEqual([0, 1]);
        expect(manualKind('CREATE TABLE a (x)', 'sqlite')).toBe('tx');
        expect(manualKind('VACUUM', 'sqlite')).toBe('single');
    });

    it('执行计划：不支持实际执行并分析，解析成树', () => {
        expect(() => checkStatement('SELECT 1', 'sqlite', true)).toThrow(
            'SQLite 不支持实际执行并分析'
        );
        const plan = parsePlan('sqlite', false, [
            [2, 0, 0, 'SCAN e'],
            [4, 0, 0, 'SEARCH d USING INTEGER PRIMARY KEY (rowid=?)'],
            [7, 4, 0, 'USE TEMP B-TREE FOR ORDER BY'],
        ]);
        expect(plan.root.children).toHaveLength(2);
        expect(plan.root.children[0]).toMatchObject({
            label: '全表扫描',
            object: 'e',
            fullScan: true,
        });
        expect(plan.root.children[1]).toMatchObject({
            label: '按索引查找',
            object: 'd',
            fullScan: false,
        });
        expect(plan.root.children[1].children[0].label).toBe(
            'USE TEMP B-TREE FOR ORDER BY'
        );
    });

    it('导出 INSERT：字符串不转义反斜杠', () => {
        expect(sqlLiteral("a\\b'c", 'text', 'sqlite')).toBe("'a\\b''c'");
    });
});

describe('SQLite 读结构', () => {
    it('导入脚本：表、外键、索引，不含 SQLite 自己的表', async () => {
        const raw = await fetchMetadata({
            databaseType,
            connection,
            query: getSQLiteQuery(),
        });
        const metadata = JSON.parse(raw);
        const tables = metadata.tables.map((t: { table: string }) => t.table);
        expect(tables).toContain('emp');
        expect(tables).toContain('seq_t');
        expect(tables).not.toContain('sqlite_sequence');
        expect(
            metadata.pk_info
                .filter((p: { table: string }) => p.table === 'pair')
                .map((p: { column: string; pk_def: string }) => [
                    p.column,
                    p.pk_def,
                ])
        ).toEqual([
            ['a', 'PRIMARY KEY (a, b)'],
            ['b', 'PRIMARY KEY (a, b)'],
        ]);
        expect(
            metadata.fk_info.map(
                (f: { table: string; reference_table: string }) =>
                    `${f.table}->${f.reference_table}`
            )
        ).toEqual(['emp->dept']);
        expect(
            metadata.indexes.some(
                (i: { name: string }) => i.name === 'emp_dept'
            )
        ).toBe(true);
    });
});

describe('SQLite 查询标签', () => {
    const tab = { owner, tabId: 'q1', databaseType, connection };

    it('手动提交：写语句前自动开始事务，回滚后数据不变', async () => {
        const result = await query.executeQuery({
            ...tab,
            manualCommit: true,
            sql: "UPDATE dept SET name = '临时' WHERE id = 2",
        });
        expect(result.results[0].affectedRows).toBe(1);
        expect(result.transaction.open).toBe(true);
        const ended = await query.endTransaction({
            owner,
            tabId: 'q1',
            action: 'rollback',
        });
        expect(ended.transaction.open).toBe(false);
        expect(count('SELECT name FROM dept WHERE id = 2')).toEqual({
            name: '销售',
        });
    });

    it('只读连接执行写语句被拦截，文件不变', async () => {
        await expect(
            query.executeQuery({
                ...tab,
                tabId: 'q2',
                connection: { ...connection, readOnly: true },
                sql: 'DELETE FROM dept',
            })
        ).rejects.toThrow('该连接为只读');
        expect(count('SELECT count(*) AS n FROM dept')).toEqual({ n: 2 });
    });
});

describe('SQLite 对象树和表数据编辑', () => {
    it('库、表、字段、索引和建表语句', async () => {
        const base = { owner, databaseType, connection };
        const dbs = await listChildren({
            ...base,
            node: { kind: 'connection' },
        });
        expect(dbs).toEqual([{ kind: 'database', name: 'main' }]);
        const objects = await listChildren({
            ...base,
            node: { kind: 'database', database: 'main' },
        });
        expect(objects.map((o: { name: string }) => o.name)).toEqual([
            'dept',
            'emp',
            'emp_v',
            'nokey',
            'pair',
            'seq_t',
        ]);
        expect(objects[2].kind).toBe('view');
        const children = await listChildren({
            ...base,
            node: { kind: 'table', database: 'main', name: 'emp' },
        });
        expect(
            children
                .filter((c: { kind: string }) => c.kind === 'index')
                .map(
                    (c: { name: string; detail: string }) =>
                        `${c.name}${c.detail}`
                )
        ).toEqual(['PRIMARY KEY(id)', 'emp_dept(dept_id)']);
        const ddl = await objectDdl({
            ...base,
            item: { kind: 'table', database: 'main', name: 'emp' },
        });
        expect(ddl).toContain('CREATE TABLE emp');
        expect(ddl).toContain('CREATE INDEX emp_dept ON emp(dept_id);');
    });

    it('表信息：主键、生成列、BLOB、视图和无键表', async () => {
        const base = { owner, databaseType, connection };
        const info = await tableEditInfo({ ...base, table: { name: 'emp' } });
        expect(info.editable).toBe(true);
        expect(info.key).toEqual(['id']);
        const byName = Object.fromEntries(
            info.columns.map((c: { name: string }) => [c.name, c])
        );
        expect(byName.full_name.readOnly).toContain('生成列');
        expect(byName.photo.readOnly).toBeTruthy();
        expect(
            (await tableEditInfo({ ...base, table: { name: 'emp_v' } })).reason
        ).toBe('视图不能编辑');
        expect(
            (await tableEditInfo({ ...base, table: { name: 'nokey' } })).reason
        ).toBe('没有主键或唯一键，不能编辑');
        const dept = await tableEditInfo({ ...base, table: { name: 'dept' } });
        expect(dept.key).toEqual(['id']);
    });

    it('生成语句并执行；别人改过时整体回滚', async () => {
        const base = { owner, databaseType, connection };
        const info = await tableEditInfo({ ...base, table: { name: 'emp' } });
        expect(
            buildEditStatements({
                databaseType,
                table: { name: 'emp' },
                info,
                changes: {
                    updates: [
                        {
                            key: { id: 1 },
                            old: { name: 'n1' },
                            set: { name: "O'Neil\\" },
                        },
                    ],
                    inserts: [{ values: {} }],
                },
            })
        ).toEqual([
            `UPDATE "emp" SET "name" = 'O''Neil\\' WHERE "id" = 1 AND "name" = 'n1'`,
            'INSERT INTO "emp" DEFAULT VALUES',
        ]);
        const ok = await executeTableEdit({
            ...base,
            tabId: 'edit-1',
            table: { name: 'emp' },
            changes: {
                updates: [
                    {
                        key: { id: 1 },
                        old: { name: 'n1' },
                        set: { name: '改' },
                    },
                ],
                deletes: [{ key: { id: 2 } }],
                inserts: [{ values: { id: 9001, name: '新' } }],
            },
        });
        expect(ok.failed).toBe(false);
        expect(count('SELECT count(*) AS n FROM emp')).toEqual({ n: 2500 });
        expect(count('SELECT name FROM emp WHERE id = 1')).toEqual({
            name: '改',
        });
        const stale = await executeTableEdit({
            ...base,
            tabId: 'edit-2',
            table: { name: 'emp' },
            changes: {
                updates: [
                    {
                        key: { id: 3 },
                        old: { name: 'n3' },
                        set: { name: '甲' },
                    },
                    {
                        key: { id: 1 },
                        old: { name: 'n1' },
                        set: { name: '乙' },
                    },
                ],
            },
        });
        expect(stale.failed).toBe(true);
        expect(count('SELECT name FROM emp WHERE id = 3')).toEqual({
            name: 'n3',
        });
        expect(count('SELECT name FROM emp WHERE id = 1')).toEqual({
            name: '改',
        });
    });
});
