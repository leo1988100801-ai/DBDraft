import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import {
    dangerText,
    writeConfirmReady,
    writeOutcomeText,
} from '../write-outcome';

const require = createRequire(import.meta.url);
const db = require('../../../../electron/db/index.cjs');
const sessions = require('../../../../electron/db/sessions.cjs');
const { planWrite } = require('../../../../electron/db/write-plan.cjs');
const {
    executeWrite,
    estimateWrite,
    checkConfirm,
    planRows,
    DISCONNECTED,
} = require('../../../../electron/db/write-exec.cjs');

describe('写入方案：按数据库分组', () => {
    it('PostgreSQL 全部放在一个事务里', () => {
        const plan = planWrite({
            databaseType: 'postgresql',
            sql: 'create table t (id int); insert into t values (1), (2); update t set id = 3 where id = 1',
        });
        expect(plan.groups).toEqual([
            { transactional: true, indexes: [0, 1, 2] },
        ]);
        expect(plan.rollbackable).toBe(true);
        expect(plan.notes[0]).toContain('整体回滚');
        expect(plan.statements.map((s: { kind: string }) => s.kind)).toEqual([
            'ddl',
            'dml',
            'dml',
        ]);
    });

    it('PostgreSQL 不能放进事务的语句单独一步', () => {
        const plan = planWrite({
            databaseType: 'postgresql',
            sql: 'insert into t values (1); create index concurrently i on t (id); delete from t where id = 1',
        });
        expect(
            plan.groups.map((g: { transactional: boolean }) => g.transactional)
        ).toEqual([true, false, true]);
        expect(plan.rollbackable).toBe(false);
        expect(plan.notes[0]).toContain('分 3 步执行');
    });

    it('MySQL 数据修改放进事务，DDL 单独执行且标为不能回滚', () => {
        const plan = planWrite({
            databaseType: 'mysql',
            sql: 'insert into t values (1); insert into t values (2); alter table t add c int; update t set c = 1 where id = 1',
        });
        expect(plan.groups).toEqual([
            { transactional: true, indexes: [0, 1] },
            {
                transactional: false,
                indexes: [2],
                note: 'DDL 执行时会自动提交，不能回滚',
            },
            { transactional: true, indexes: [3] },
        ]);
        expect(plan.rollbackable).toBe(false);
        expect(plan.notes[0]).toContain('分 3 步执行');
    });

    it('连续几条不能回滚的语句在说明里算一步', () => {
        const mixed = planWrite({
            databaseType: 'mysql',
            sql: 'insert into t values (1); alter table t add c int; alter table t add d int; insert into t values (2)',
        });
        expect(mixed.groups).toHaveLength(4);
        expect(mixed.notes[0]).toContain('分 3 步执行');
        const onlyDdl = planWrite({
            databaseType: 'mysql',
            sql: 'alter table t add c int; alter table t add d int',
        });
        expect(onlyDdl.notes[0]).toContain('不能放在事务里');
    });

    it('CockroachDB 的 DDL 和数据修改分成两个事务', () => {
        const plan = planWrite({
            databaseType: 'cockroachdb',
            sql: 'create table t (id int); create index i on t (id); insert into t values (1); delete from t where id = 1',
        });
        expect(plan.groups).toEqual([
            { transactional: true, indexes: [0, 1] },
            { transactional: true, indexes: [2, 3] },
        ]);
        expect(plan.notes[0]).toContain('CockroachDB');
    });

    it('ClickHouse 每条单独执行，标为不能回滚', () => {
        const plan = planWrite({
            databaseType: 'clickhouse',
            sql: 'insert into t values (1); alter table t delete where id = 1',
        });
        expect(plan.groups).toHaveLength(2);
        expect(
            plan.groups.every(
                (g: { transactional: boolean }) => !g.transactional
            )
        ).toBe(true);
        expect(plan.rollbackable).toBe(false);
        expect(plan.notes[0]).toContain('ClickHouse 没有事务');
        expect(plan.statements[1].kind).toBe('dml');
        expect(
            planWrite({
                databaseType: 'clickhouse',
                sql: 'alter table t add column c Int8',
            }).statements[0].kind
        ).toBe('ddl');
    });

    it('按 statements 传入时记下每条来自第几项', () => {
        const plan = planWrite({
            databaseType: 'postgresql',
            statements: [
                "alter table t add c int; comment on column t.c is 'x'",
                'insert into t values (1)',
            ],
        });
        expect(
            plan.statements.map((s: { source: number }) => s.source)
        ).toEqual([0, 0, 1]);
    });

    it('拒绝事务控制语句和空语句', () => {
        expect(() =>
            planWrite({
                databaseType: 'postgresql',
                sql: 'begin; delete from t where id = 1; commit',
            })
        ).toThrow(/不要写 BEGIN/);
        expect(() =>
            planWrite({ databaseType: 'mysql', sql: 'start transaction' })
        ).toThrow(/不要写 BEGIN/);
        expect(() =>
            planWrite({ databaseType: 'postgresql', sql: ' -- 空\n' })
        ).toThrow('没有要执行的语句');
    });

    it('只有查询时 writes 为假', () => {
        expect(
            planWrite({ databaseType: 'postgresql', sql: 'select 1' }).writes
        ).toBe(false);
    });
});

describe('写入方案：危险语句', () => {
    const dangers = (sql: string, databaseType = 'postgresql') =>
        planWrite({ databaseType, sql }).statements[0].dangers;

    it('没有 WHERE 的 DELETE、UPDATE 单独标出', () => {
        expect(dangers('delete from t')).toEqual(['delete-all']);
        expect(dangers('update t set a = 1')).toEqual(['update-all']);
        expect(dangers('delete from t where id = 1')).toEqual([]);
        expect(dangers("update t set a = 'where' ")).toEqual(['update-all']);
        expect(
            dangers('delete from t where id in (select id from s where x)')
        ).toEqual([]);
    });

    it('删除对象、列和清空表', () => {
        expect(dangers('drop table t')).toEqual(['drop']);
        expect(dangers('alter table t drop column c')).toEqual(['drop']);
        expect(dangers('alter table t alter column c drop default')).toEqual(
            []
        );
        expect(dangers('alter table t alter column c drop not null')).toEqual(
            []
        );
        expect(dangers('truncate table t')).toEqual(['truncate']);
        expect(dangers("comment on table t is 'drop table x'")).toEqual([]);
    });

    it('同步到数据库时有 DROP、TRUNCATE 整体拒绝', () => {
        expect(() =>
            planWrite({
                databaseType: 'postgresql',
                statements: ['insert into t values (1)', 'drop table t'],
                forbidDrop: true,
            })
        ).toThrow('不执行 DROP / TRUNCATE');
        expect(() =>
            planWrite({
                databaseType: 'postgresql',
                statements: ['delete from t'],
                forbidDrop: true,
            })
        ).not.toThrow();
    });
});

describe('写入方案：估算影响行数', () => {
    const estimate = (sql: string, databaseType = 'postgresql') =>
        planWrite({ databaseType, sql }).statements[0].estimate;

    it('UPDATE、DELETE 换成同条件的 COUNT', () => {
        expect(estimate('delete from s.t where id > 3 returning id')).toEqual({
            sql: 'SELECT COUNT(*) FROM s.t WHERE id > 3',
        });
        expect(estimate('delete from t')).toEqual({
            sql: 'SELECT COUNT(*) FROM t',
        });
        expect(estimate("update t set a = 1, b = 'x' where id = 1")).toEqual({
            sql: 'SELECT COUNT(*) FROM t WHERE id = 1',
        });
        expect(
            estimate('delete from t where a = 1 order by id limit 10', 'mysql')
        ).toEqual({
            sql: 'SELECT COUNT(*) FROM t WHERE a = 1',
            limit: 10,
        });
    });

    it('INSERT ... VALUES 直接数行数', () => {
        expect(
            estimate("insert into t (a, b) values (1, '(x)'), (2, 'y')")
        ).toEqual({ rows: 2 });
        expect(estimate('insert into t select * from s')).toBeUndefined();
    });

    it('多表写法不生成 COUNT，改用执行计划', () => {
        expect(
            estimate('update t set a = s.a from s where s.id = t.id')
        ).toBeUndefined();
        expect(
            estimate('delete from t using s where s.id = t.id')
        ).toBeUndefined();
        expect(
            estimate('update t join s on s.id = t.id set t.a = 1', 'mysql')
        ).toBeUndefined();
        expect(
            estimate('update t, s set t.a = 1 where s.id = t.id', 'mysql')
        ).toBeUndefined();
    });

    it('ClickHouse 的 ALTER TABLE ... DELETE', () => {
        expect(
            estimate(
                'alter table db.t on cluster c delete where d < today()',
                'clickhouse'
            )
        ).toEqual({
            sql: 'SELECT COUNT(*) FROM db.t WHERE d < today()',
        });
    });

    it('执行计划取第一个有行数的步骤', () => {
        expect(
            planRows({
                rows: 0,
                children: [{ rows: 0, children: [{ rows: 42 }] }],
            })
        ).toBe(42);
        expect(planRows({ rows: 0 })).toBe(0);
    });
});

describe('写入执行前的确认', () => {
    const plan = (sql: string) =>
        planWrite({ databaseType: 'postgresql', sql });

    it('只读连接拒绝执行', () => {
        expect(() =>
            checkConfirm({
                connection: { readOnly: true },
                guard: {},
                confirm: {},
                plan: plan('insert into t values (1)'),
            })
        ).toThrow(/只读/);
    });

    it('生产连接要输入连接名', () => {
        const args = {
            connection: {},
            guard: { env: 'prod', name: '交易库' },
            plan: plan('insert into t values (1)'),
        };
        expect(() => checkConfirm({ ...args, confirm: {} })).toThrow(
            '生产连接需要输入连接名'
        );
        expect(() =>
            checkConfirm({ ...args, confirm: { name: '交易' } })
        ).toThrow('生产连接需要输入连接名');
        expect(() =>
            checkConfirm({ ...args, confirm: { name: ' 交易库 ' } })
        ).not.toThrow();
    });

    it('危险语句要勾选确认', () => {
        const args = {
            connection: {},
            guard: { env: 'test' },
            plan: plan('delete from t'),
        };
        expect(() => checkConfirm({ ...args, confirm: {} })).toThrow(
            /勾选确认/
        );
        expect(() =>
            checkConfirm({ ...args, confirm: { dangers: true } })
        ).not.toThrow();
    });
});

describe('确认框的确认按钮', () => {
    const plan = (sql: string) =>
        planWrite({ databaseType: 'postgresql', sql });

    it('有危险语句要勾选，生产连接要输入连接名', () => {
        expect(writeConfirmReady(undefined, {}, undefined)).toBe(false);
        expect(
            writeConfirmReady(plan('insert into t values (1)'), {}, undefined)
        ).toBe(true);
        expect(writeConfirmReady(plan('delete from t'), {}, undefined)).toBe(
            false
        );
        expect(
            writeConfirmReady(
                plan('delete from t'),
                { dangers: true },
                undefined
            )
        ).toBe(true);
        const prod = { name: '交易库' };
        expect(
            writeConfirmReady(
                plan('insert into t values (1)'),
                { name: '交易' },
                prod
            )
        ).toBe(false);
        expect(
            writeConfirmReady(
                plan('insert into t values (1)'),
                { name: '交易库 ' },
                prod
            )
        ).toBe(true);
    });

    it('删全表的警告带上计数', () => {
        expect(dangerText('delete-all', 12345)).toBe(
            '没有 WHERE 条件，将删除全表 12,345 行'
        );
        expect(dangerText('update-all')).toBe('没有 WHERE 条件，将更新全表');
    });
});

type Log = string[];
const original = { ...db.drivers };
let log: Log = [];
let behavior: {
    fail?: RegExp;
    reset?: RegExp;
    hang?: RegExp;
    count?: number;
} = {};

const install = (type: string) => {
    db.drivers[type] = {
        openSession: async () => {
            let dead = false;
            let hanging: ((e: Error) => void) | null = null;
            const session = {
                alive: () => !dead,
                cancel: async () =>
                    hanging?.(
                        new Error('canceling statement due to user request')
                    ),
                command: async (sql: string) => {
                    if (dead) throw new Error('Connection terminated');
                    log.push(sql);
                },
                openCursor: async (sql: string) => {
                    if (dead) throw new Error('Connection terminated');
                    log.push(sql);
                    if (behavior.hang?.test(sql)) {
                        await new Promise((_, reject) => (hanging = reject));
                    }
                    if (behavior.reset?.test(sql)) {
                        dead = true;
                        throw Object.assign(
                            new Error('Connection terminated unexpectedly'),
                            { code: 'ECONNRESET' }
                        );
                    }
                    if (behavior.fail?.test(sql))
                        throw new Error(`语法错误：${sql}`);
                    const isCount = /^SELECT COUNT/i.test(sql);
                    return {
                        columns: isCount ? [{ name: 'count' }] : [],
                        affectedRows: isCount ? undefined : 1,
                        read: async () => ({
                            rows: isCount ? [[behavior.count ?? 7]] : [],
                            done: true,
                        }),
                        close: async () => {},
                    };
                },
                close: async () => {
                    dead = true;
                    hanging?.(new Error('Connection terminated'));
                },
            };
            return session;
        },
    };
};

beforeEach(() => {
    log = [];
    behavior = {};
    install('postgresql');
    install('mysql');
    install('clickhouse');
});

afterEach(async () => {
    await sessions.closeAll();
    Object.assign(db.drivers, original);
});

const connection = { host: 'db', port: 5432, user: 'u', password: 'p' };
const exec = (databaseType: string, sql: string, extra: object = {}) =>
    executeWrite({
        owner: 1,
        tabId: 'w1',
        databaseType,
        connection,
        guard: { env: 'test', readOnly: false, name: '测试库' },
        confirm: { dangers: true },
        sql,
        ...extra,
    });

describe('写入执行器', () => {
    it('全部成功时提交事务', async () => {
        const out = await exec(
            'postgresql',
            'insert into t values (1); update t set a = 1 where id = 1'
        );
        expect(log).toEqual([
            'BEGIN',
            'insert into t values (1)',
            'update t set a = 1 where id = 1',
            'COMMIT',
        ]);
        expect(out.failed).toBe(false);
        expect(out.groups).toEqual([{ status: 'committed' }]);
        expect(out.results.map((r: { status: string }) => r.status)).toEqual([
            'ok',
            'ok',
        ]);
        expect(out.effective).toBe(2);
        expect(writeOutcomeText(out)).toBe('已提交，共 2 条');
        expect(sessions.sessionCount()).toBe(0);
    });

    it('中间出错时整体回滚，前面执行过的标为已回滚', async () => {
        behavior.fail = /values \(2\)/;
        const out = await exec(
            'postgresql',
            'insert into t values (1); insert into t values (2); insert into t values (3)'
        );
        expect(log).toEqual([
            'BEGIN',
            'insert into t values (1)',
            'insert into t values (2)',
            'ROLLBACK',
        ]);
        expect(out.results.map((r: { status: string }) => r.status)).toEqual([
            'rolledBack',
            'error',
            'skipped',
        ]);
        expect(out.rolledBack).toBe(true);
        expect(out.effective).toBe(0);
        expect(writeOutcomeText(out)).toBe(
            '第 2 条语句出错，已全部回滚，数据库没有改动，后面的没有执行'
        );
    });

    it('MySQL 的 DDL 单独执行，后面出错时只回滚出错的事务', async () => {
        behavior.fail = /values \(2\)/;
        const out = await exec(
            'mysql',
            'insert into t values (1); alter table t add c int; insert into t values (2)'
        );
        expect(log).toEqual([
            'START TRANSACTION',
            'insert into t values (1)',
            'COMMIT',
            'alter table t add c int',
            'START TRANSACTION',
            'insert into t values (2)',
            'ROLLBACK',
        ]);
        expect(out.groups.map((g: { status: string }) => g.status)).toEqual([
            'committed',
            'done',
            'rolledBack',
        ]);
        expect(out.effective).toBe(2);
        expect(writeOutcomeText(out)).toBe(
            '第 3 条语句出错，所在的事务已回滚，前面 2 条已经生效（在不能回滚的步骤或已提交的事务里）'
        );
    });

    it('ClickHouse 不开事务，出错时前面的保留', async () => {
        behavior.fail = /values \(2\)/;
        const out = await exec(
            'clickhouse',
            'insert into t values (1); insert into t values (2); insert into t values (3)'
        );
        expect(log).toEqual([
            'insert into t values (1)',
            'insert into t values (2)',
        ]);
        expect(out.rolledBack).toBe(false);
        expect(out.results.map((r: { status: string }) => r.status)).toEqual([
            'ok',
            'error',
            'skipped',
        ]);
        expect(writeOutcomeText(out)).toBe(
            '第 2 条语句出错，前面 1 条已经生效，后面的没有执行'
        );
    });

    it('连接断开时不发 ROLLBACK，说明没有自动重试', async () => {
        behavior.reset = /values \(2\)/;
        const out = await exec(
            'postgresql',
            'insert into t values (1); insert into t values (2)'
        );
        expect(log).not.toContain('ROLLBACK');
        expect(out.disconnected).toBe(true);
        expect(out.results[1].error).toBe(DISCONNECTED);
        expect(out.results[0].status).toBe('rolledBack');
    });

    it('取消时回滚当前事务', async () => {
        behavior.hang = /pg_sleep/;
        const running = exec(
            'postgresql',
            'insert into t values (1); update t set a = pg_sleep(9) where id = 1'
        );
        await new Promise((r) => setTimeout(r, 20));
        await sessions.cancelTab(1, 'w1', { waitMs: 1000 });
        const out = await running;
        expect(out.cancelled).toBe(true);
        expect(out.disconnected).toBe(false);
        expect(log[log.length - 1]).toBe('ROLLBACK');
        expect(writeOutcomeText(out)).toBe(
            '已取消，已全部回滚，数据库没有改动'
        );
    });

    it('同步到数据库：拒绝删表，允许删除默认值，注释开头的语句照常执行', async () => {
        const sync = (statements: string[]) =>
            exec('postgresql', '', {
                sql: undefined,
                statements,
                forbidDrop: true,
            });
        await expect(
            sync(['create table a()', 'DROP TABLE a'])
        ).rejects.toThrow('不执行 DROP');
        await expect(sync(['truncate a'])).rejects.toThrow('不执行 DROP');
        expect(log).toEqual([]);
        const out = await sync([
            '-- 注释\ncreate table a()',
            'alter table a alter column b drop default',
        ]);
        expect(out.failed).toBe(false);
        expect(log[0]).toBe('BEGIN');
        expect(log[log.length - 1]).toBe('COMMIT');
    });

    it('没有确认时不连接数据库', async () => {
        await expect(
            exec('postgresql', 'delete from t', { confirm: {} })
        ).rejects.toThrow(/勾选确认/);
        await expect(
            exec('postgresql', 'insert into t values (1)', {
                guard: { env: 'prod', name: '交易库' },
                confirm: {},
            })
        ).rejects.toThrow('生产连接需要输入连接名');
        expect(log).toEqual([]);
    });

    it('估算：COUNT 结果、VALUES 行数，用只读会话', async () => {
        behavior.count = 100;
        const plan = planWrite({
            databaseType: 'postgresql',
            sql: "delete from t; insert into t values (1), (2), (3); update t set a = 1 where b = 'x'",
        });
        const out = await estimateWrite({
            owner: 1,
            databaseType: 'postgresql',
            connection,
            plan,
        });
        expect(out).toEqual({
            0: { rows: 100, source: 'count' },
            1: { rows: 3, source: 'values' },
            2: { rows: 100, source: 'count' },
        });
        expect(log).toEqual([
            'SELECT COUNT(*) FROM t',
            "SELECT COUNT(*) FROM t WHERE b = 'x'",
        ]);
        expect(sessions.sessionCount()).toBe(0);
    });

    it('估算：COUNT 超过 LIMIT 时按 LIMIT 显示', async () => {
        behavior.count = 500;
        const plan = planWrite({
            databaseType: 'mysql',
            sql: 'delete from t where a = 1 limit 10',
        });
        const out = await estimateWrite({
            owner: 1,
            databaseType: 'mysql',
            connection,
            plan,
        });
        expect(out[0]).toEqual({ rows: 10, source: 'count' });
    });
});
