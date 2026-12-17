import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../../../../electron/db/index.cjs');
const sessions = require('../../../../electron/db/sessions.cjs');
const query = require('../../../../electron/db/query.cjs');
const {
    manualKind,
    implicitCommitAt,
} = require('../../../../electron/db/write-plan.cjs');

describe('手动提交时语句的处理', () => {
    it('PostgreSQL：查询不开事务，写语句和 DDL 要开，VACUUM 等不能放进事务', () => {
        const pg = (sql: string) => manualKind(sql, 'postgresql');
        expect(pg('select * from t')).toBe('read');
        expect(pg('insert into t values (1)')).toBe('tx');
        expect(pg('update t set a = 1')).toBe('tx');
        expect(pg('create table t (a int)')).toBe('tx');
        expect(pg('vacuum t')).toBe('single');
        expect(pg('create index concurrently i on t (a)')).toBe('single');
        expect(pg('begin')).toBe('begin');
        expect(pg('start transaction')).toBe('begin');
        expect(pg('commit')).toBe('end');
        expect(pg('rollback')).toBe('end');
        expect(pg('rollback to savepoint s')).toBe('control');
        expect(pg('savepoint s')).toBe('control');
    });

    it('MySQL 的 DDL 会先提交前面的修改；ClickHouse 没有事务', () => {
        expect(manualKind('create table t (a int)', 'mysql')).toBe('implicit');
        expect(manualKind('alter table t add b int', 'mariadb')).toBe(
            'implicit'
        );
        expect(manualKind('delete from t where a = 1', 'mysql')).toBe('tx');
        expect(manualKind('insert into t values (1)', 'clickhouse')).toBe(
            'single'
        );
    });

    it('找出会顺带提交未提交修改的 DDL', () => {
        const create = 'create table x (a int)';
        const insert = 'insert into t values (1)';
        expect(implicitCommitAt([create], 'mysql', false)).toBe(-1);
        expect(implicitCommitAt([create], 'mysql', true)).toBe(0);
        expect(implicitCommitAt([insert, create], 'mysql', false)).toBe(1);
        expect(
            implicitCommitAt([insert, 'commit', create], 'mysql', false)
        ).toBe(-1);
        expect(implicitCommitAt([create, insert, create], 'mysql', false)).toBe(
            2
        );
        expect(implicitCommitAt([insert, create], 'postgresql', true)).toBe(-1);
    });
});

// 假驱动：记下执行的语句，按 BEGIN / COMMIT / ROLLBACK 维护事务状态。
type FakeState = {
    log: string[];
    commitError?: string;
};
const original = { ...db.drivers };
let state: FakeState;

const fakeDriver = {
    openSession: async () => {
        const session = { tx: false, failed: false };
        const mark = (sql: string) => {
            if (/^\s*(begin|start transaction)/i.test(sql)) session.tx = true;
            if (/^\s*(commit|rollback)\s*$/i.test(sql)) {
                session.tx = false;
                session.failed = false;
            }
        };
        return {
            alive: () => true,
            close: async () => {},
            inTransaction: async () => session.tx,
            transactionFailed: () => session.failed,
            command: async (sql: string) => {
                state.log.push(sql);
                if (sql === 'COMMIT' && state.commitError) {
                    session.tx = false;
                    throw new Error(state.commitError);
                }
                mark(sql);
            },
            openCursor: async (sql: string) => {
                state.log.push(sql);
                if (sql.includes('bad')) {
                    if (session.tx) session.failed = true;
                    throw new Error('语法错误');
                }
                mark(sql);
                return {
                    columns: [],
                    affectedRows: 1,
                    read: async () => ({ rows: [], done: true }),
                    close: async () => {},
                };
            },
        };
    },
};

beforeEach(() => {
    state = { log: [] };
    db.drivers.postgresql = fakeDriver;
    db.drivers.mysql = fakeDriver;
    db.drivers.clickhouse = fakeDriver;
});

afterEach(async () => {
    sessions.onTransactionNotice(() => {});
    await sessions.closeAll();
    Object.assign(db.drivers, original);
});

const tab = {
    owner: 1,
    tabId: 'q',
    databaseType: 'postgresql',
    connection: { host: 'db' },
};
const exec = (sql: string, patch: object = {}) =>
    query.executeQuery({ ...tab, manualCommit: true, sql, ...patch });

describe('查询标签手动提交', () => {
    it('查询不开始事务；第一条写语句前自动 BEGIN，之后沿用同一个事务', async () => {
        const read = await exec('select 1');
        expect(read.transaction).toEqual({ open: false });
        expect(state.log).toEqual(['select 1']);

        const first = await exec('insert into t values (1)');
        expect(first.transaction).toEqual({ open: true });
        await exec('update t set a = 2');
        expect(state.log).toEqual([
            'select 1',
            'BEGIN',
            'insert into t values (1)',
            'update t set a = 2',
        ]);
        expect(sessions.pendingTransactions(1)).toEqual(['q']);
        expect(sessions.pendingTransactions(2)).toEqual([]);
    });

    it('提交、回滚后事务结束', async () => {
        await exec('insert into t values (1)');
        const committed = await query.endTransaction({
            ...tab,
            action: 'commit',
        });
        expect(committed).toEqual({ transaction: { open: false } });
        expect(state.log.at(-1)).toBe('COMMIT');
        expect(sessions.pendingTransactions(1)).toEqual([]);

        await exec('delete from t where a = 1');
        await query.endTransaction({ ...tab, action: 'rollback' });
        expect(state.log.slice(-3)).toEqual([
            'BEGIN',
            'delete from t where a = 1',
            'ROLLBACK',
        ]);
    });

    it('自动提交、ClickHouse、不能放进事务的语句都不自动 BEGIN', async () => {
        await query.executeQuery({ ...tab, sql: 'insert into t values (1)' });
        await exec('vacuum t');
        await exec('insert into t values (1)', {
            databaseType: 'clickhouse',
            tabId: 'ch',
        });
        expect(state.log).not.toContain('BEGIN');
        expect(state.log).not.toContain('START TRANSACTION');
    });

    it('MySQL 用 START TRANSACTION；自己写了 BEGIN 时不重复开始', async () => {
        await exec('insert into t values (1)', { databaseType: 'mysql' });
        expect(state.log[0]).toBe('START TRANSACTION');
        state.log = [];
        await exec('begin; insert into t values (2)', { tabId: 'b' });
        expect(state.log).toEqual(['begin', 'insert into t values (2)']);
    });

    it('事务里有语句出错后只能回滚', async () => {
        const out = await exec('insert into t values (1); insert bad');
        expect(out.transaction).toEqual({ open: true, failed: true });
        await expect(
            query.endTransaction({ ...tab, action: 'commit' })
        ).rejects.toThrow('只能回滚');
        const rolled = await query.endTransaction({
            ...tab,
            action: 'rollback',
        });
        expect(rolled.transaction).toEqual({ open: false });
    });

    it('提交时数据库报错：返回错误和实际的事务状态', async () => {
        await exec('insert into t values (1)');
        state.commitError = '违反延迟检查的约束';
        const out = await query.endTransaction({ ...tab, action: 'commit' });
        expect(out).toEqual({
            transaction: { open: false },
            error: '违反延迟检查的约束',
        });
    });

    it('会话已经不在时提交返回 lost', async () => {
        await expect(
            query.endTransaction({ ...tab, tabId: 'none', action: 'commit' })
        ).resolves.toEqual({ transaction: { open: false }, lost: true });
    });

    it('MySQL 有未提交的修改时，执行 DDL 前能查出要提醒的语句', async () => {
        const my = { ...tab, databaseType: 'mysql' };
        expect(
            query.implicitCommitCheck({ ...my, sql: 'create table x (a int)' })
        ).toBeNull();
        await exec('insert into t values (1)', { databaseType: 'mysql' });
        expect(
            query.implicitCommitCheck({
                ...my,
                sql: 'select 1; create table x (a int)',
            })
        ).toEqual({ index: 1, statement: 'create table x (a int)' });
        expect(
            query.implicitCommitCheck({ ...tab, sql: 'create table x (a int)' })
        ).toBeNull();
    });

    it('有未提交修改的会话空闲 25 分钟提醒一次，30 分钟释放后通知', async () => {
        const notices: object[] = [];
        sessions.onTransactionNotice((n: object) => notices.push(n));
        await exec('insert into t values (1)');
        await exec('select 1', { tabId: 'other' });
        const t0 = Date.now();
        await sessions.sweep(t0 + 26 * 60 * 1000);
        await sessions.sweep(t0 + 27 * 60 * 1000);
        expect(notices).toEqual([
            { owner: '1', tabId: 'q', kind: 'idle-warning' },
        ]);
        await sessions.sweep(t0 + 31 * 60 * 1000);
        expect(notices).toEqual([
            { owner: '1', tabId: 'q', kind: 'idle-warning' },
            { owner: '1', tabId: 'q', kind: 'idle-released' },
        ]);
        expect(sessions.pendingTransactions(1)).toEqual([]);
        expect(sessions.sessionCount()).toBe(0);
    });
});
