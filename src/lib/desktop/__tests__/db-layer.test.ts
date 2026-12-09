import { afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../../../../electron/db/index.cjs');
const pg = require('../../../../electron/db/drivers/postgres.cjs');
const mysql = require('../../../../electron/db/drivers/mysql.cjs');

type ResultSet = { columns: { name: string }[]; rows: unknown[][] };

const original = { ...db.drivers };
afterEach(() => Object.assign(db.drivers, original));

// 用假驱动代替真实数据库，记录收到的语句。
function fakeDriver(
    query: (sql: string) => ResultSet[],
    failOn?: string
): { log: string[]; closed: () => boolean } {
    const log: string[] = [];
    let closed = false;
    db.drivers.postgresql = {
        openSession: async () => ({
            query: async (sql: string) => query(sql),
            command: async (sql: string) => {
                log.push(sql);
                if (failOn && sql.includes(failOn)) throw new Error('语法错误');
            },
            close: async () => {
                closed = true;
            },
        }),
    };
    return { log, closed: () => closed };
}

const conn = { host: ' db.example.com\u200b ', port: '5432' };

describe('读结构', () => {
    it('取最后一个有行的结果集的第一个单元格', async () => {
        const fake = fakeDriver(() => [
            { columns: [{ name: 'a' }], rows: [['旧']] },
            { columns: [{ name: 'b' }], rows: [[Buffer.from('{"t":1}')]] },
            { columns: [], rows: [] },
        ]);
        await expect(
            db.fetchMetadata({
                databaseType: 'postgresql',
                connection: conn,
                query: 'select 1',
            })
        ).resolves.toBe('{"t":1}');
        expect(fake.closed()).toBe(true);
    });

    it('没有结果、结果为空、缺少查询、未知类型时给出中文错误', async () => {
        fakeDriver(() => [{ columns: [], rows: [] }]);
        const run = (patch: object) =>
            db.fetchMetadata({
                databaseType: 'postgresql',
                connection: conn,
                query: 'select 1',
                ...patch,
            });
        await expect(run({})).rejects.toThrow('查询没有返回结果');
        fakeDriver(() => [{ columns: [{ name: 'a' }], rows: [[null]] }]);
        await expect(run({})).rejects.toThrow('查询结果为空');
        await expect(run({ query: '' })).rejects.toThrow('缺少元数据查询脚本');
        await expect(run({ connection: { host: ' ' } })).rejects.toThrow(
            '请填写主机地址'
        );
        await expect(run({ databaseType: 'oracle' })).rejects.toThrow(
            '不支持直连的数据库类型'
        );
    });
});

describe('执行同步语句', () => {
    it('PostgreSQL 在事务里执行，出错后回滚并跳过后面的语句', async () => {
        const fake = fakeDriver(() => [], 'bad');
        const outcome = await db.executeStatements({
            databaseType: 'postgresql',
            connection: conn,
            statements: [
                '-- 注释\ncreate table a()',
                'bad',
                'create table c()',
            ],
        });
        expect(fake.log).toEqual([
            'BEGIN',
            'create table a()',
            'bad',
            'ROLLBACK',
        ]);
        expect(outcome.failed).toBe(true);
        expect(outcome.rolledBack).toBe(true);
        expect(
            outcome.results.map((r: { status: string }) => r.status)
        ).toEqual(['ok', 'error', 'skipped']);
        expect(fake.closed()).toBe(true);
    });

    it('全部成功时提交', async () => {
        const fake = fakeDriver(() => []);
        const outcome = await db.executeStatements({
            databaseType: 'postgresql',
            connection: conn,
            statements: ['create table a()'],
        });
        expect(fake.log).toEqual(['BEGIN', 'create table a()', 'COMMIT']);
        expect(outcome.failed).toBe(false);
    });

    it('拒绝删表和清空表，允许删除默认值和非空约束', async () => {
        const fake = fakeDriver(() => []);
        const run = (sql: string) =>
            db.executeStatements({
                databaseType: 'postgresql',
                connection: conn,
                statements: [sql],
            });
        await expect(run('DROP TABLE a')).rejects.toThrow('不执行 DROP');
        await expect(run('truncate a')).rejects.toThrow('不执行 DROP');
        await expect(
            run('alter table a alter column b drop default')
        ).resolves.toMatchObject({ failed: false });
        await expect(
            run('alter table a alter column b drop not null')
        ).resolves.toMatchObject({ failed: false });
        expect(fake.log).not.toContain('DROP TABLE a');
    });
});

describe('结果集转换', () => {
    it('PostgreSQL 单条和多条语句都转成结果集数组', () => {
        const one = { fields: [{ name: 'x' }], rows: [[1]], rowCount: 1 };
        expect(pg.toResultSets(one)).toEqual([
            {
                columns: [{ name: 'x', kind: 'text' }],
                rows: [[1]],
                affectedRows: 1,
            },
        ]);
        expect(pg.toResultSets([one, { fields: [], rows: [] }])).toHaveLength(
            2
        );
    });

    it('MySQL 单条、多条以及不返回行的语句', () => {
        const fields = [{ name: 'x' }];
        expect(mysql.toResultSets([[1]], fields)).toEqual([
            { columns: [{ name: 'x', kind: 'text' }], rows: [[1]] },
        ]);
        expect(mysql.toResultSets({ affectedRows: 3 }, undefined)).toEqual([
            { columns: [], rows: [], affectedRows: 3 },
        ]);
        expect(
            mysql.toResultSets(
                [{ affectedRows: 0 }, [[2]]],
                [undefined, fields]
            )
        ).toEqual([
            { columns: [], rows: [], affectedRows: 0 },
            { columns: [{ name: 'x', kind: 'text' }], rows: [[2]] },
        ]);
    });
});
