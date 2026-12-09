import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../../../../electron/db/index.cjs');
const sessions = require('../../../../electron/db/sessions.cjs');
const query = require('../../../../electron/db/query.cjs');
const {
    splitStatements,
    firstKeyword,
} = require('../../../../electron/db/sql-split.cjs');
const convert = require('../../../../electron/db/convert.cjs');

describe('拆分语句', () => {
    it('按分号拆分，去掉空语句和只有注释的语句', () => {
        expect(
            splitStatements('select 1; ;\n-- 注释\n; select 2', 'postgresql')
        ).toEqual(['select 1', 'select 2']);
    });

    it('字符串、标识符、注释里的分号不拆', () => {
        expect(
            splitStatements(
                `select 'a;b', "c;d" /* e; */ from t; select 'it''s;'`,
                'postgresql'
            )
        ).toEqual([`select 'a;b', "c;d" /* e; */ from t`, `select 'it''s;'`]);
        expect(
            splitStatements("select `a;b`, 'x\\';y' # z;\n; select 2", 'mysql')
        ).toEqual(["select `a;b`, 'x\\';y' # z;", 'select 2']);
    });

    it('PostgreSQL 的 $标记$ 函数体、嵌套注释、E 字符串', () => {
        const fn = `create function f() returns int as $body$ begin return 1; end; $body$ language plpgsql`;
        expect(splitStatements(`${fn}; select $1`, 'postgresql')).toEqual([
            fn,
            'select $1',
        ]);
        expect(
            splitStatements(
                'select /* a /* b; */ c; */ 1; select 2',
                'postgresql'
            )
        ).toEqual(['select /* a /* b; */ c; */ 1', 'select 2']);
        expect(
            splitStatements(
                `select E'a\\';b'; select 'c\\'; select 3`,
                'postgresql'
            )
        ).toEqual([`select E'a\\';b'`, `select 'c\\'`, 'select 3']);
    });

    it('取第一个关键字时跳过注释和括号', () => {
        expect(firstKeyword('-- x\n/* y */ (select 1)', 'clickhouse')).toBe(
            'SELECT'
        );
        expect(firstKeyword('  insert into t', 'clickhouse')).toBe('INSERT');
    });
});

describe('值的转换', () => {
    it('二进制显示为十六进制，超长时注明字节数', () => {
        expect(convert.convertValue(Buffer.from([1, 255]))).toBe('0x01ff');
        expect(convert.convertValue(Buffer.alloc(100))).toBe(
            `0x${'00'.repeat(64)}…（共 100 字节）`
        );
    });

    it('大整数、日期、嵌套的数组和 JSON', () => {
        expect(convert.convertValue(12345678901234567890n)).toBe(
            '12345678901234567890'
        );
        expect(convert.convertValue(new Date(Date.UTC(2026, 0, 2)))).toBe(
            '2026-01-02T00:00:00.000Z'
        );
        expect(
            convert.convertValue({ a: [Buffer.from([7]), null], b: 1 })
        ).toEqual({ a: ['0x07', null], b: 1 });
        expect(convert.convertValue(undefined)).toBeNull();
    });

    it('各数据库的列类型归类', () => {
        expect(convert.pgKind(20)).toBe('number');
        expect(convert.pgKind(1184)).toBe('time');
        expect(convert.pgKind(3802)).toBe('json');
        expect(convert.pgKind(25)).toBe('text');
        expect(convert.mysqlKind({ columnType: 8 })).toBe('number');
        expect(convert.mysqlKind({ columnType: 252, characterSet: 63 })).toBe(
            'binary'
        );
        expect(convert.mysqlKind({ columnType: 252, characterSet: 255 })).toBe(
            'text'
        );
        expect(convert.clickhouseKind('Nullable(Decimal(38, 4))')).toBe(
            'number'
        );
        expect(convert.clickhouseKind('LowCardinality(String)')).toBe('text');
        expect(convert.clickhouseKind('Array(UInt8)')).toBe('array');
        expect(convert.clickhouseKind("DateTime64(3, 'UTC')")).toBe('time');
    });
});

// 假驱动：表名后的数字表示行数，如 select * from t2500。
const original = { ...db.drivers };
let closedCursors = 0;

beforeEach(() => {
    closedCursors = 0;
    db.drivers.postgresql = {
        openSession: async () => ({
            alive: () => true,
            close: async () => {},
            openCursor: async (sql: string) => {
                if (sql.includes('bad')) throw new Error('语法错误');
                const total = Number(/t(\d+)/.exec(sql)?.[1] ?? 0);
                let next = 0;
                return {
                    columns: total ? [{ name: 'n', kind: 'number' }] : [],
                    affectedRows: total ? undefined : 3,
                    read: async (n: number) => {
                        const count = Math.min(n, total - next);
                        const rows = Array.from({ length: count }, (_, i) => [
                            next + i,
                        ]);
                        next += count;
                        return { rows, done: next >= total };
                    },
                    close: async () => {
                        closedCursors += 1;
                    },
                };
            },
        }),
    };
});

afterEach(async () => {
    await sessions.closeAll();
    Object.assign(db.drivers, original);
});

const tab = {
    owner: 1,
    tabId: 'q',
    databaseType: 'postgresql',
    connection: { host: 'db' },
};

describe('分批读取', () => {
    it('先返回 1000 行，之后每次取 1000 行直到取完', async () => {
        const { queryId, results } = await query.executeQuery({
            ...tab,
            sql: 'select * from t2500',
        });
        expect(results[0].rows).toHaveLength(1000);
        expect(results[0].done).toBe(false);
        const second = await query.fetchMore({ ...tab, queryId });
        expect(second).toMatchObject({ fetched: 2000, done: false });
        expect(second.rows[0]).toEqual([1000]);
        const third = await query.fetchMore({ ...tab, queryId });
        expect(third).toMatchObject({ fetched: 2500, done: true });
        expect(third.rows).toHaveLength(500);
        await expect(query.fetchMore({ ...tab, queryId })).rejects.toThrow(
            '结果已失效'
        );
    });

    it('读到 50 万行停止并标明已达上限', async () => {
        const { queryId } = await query.executeQuery({
            ...tab,
            sql: 'select * from t600000',
        });
        let last;
        do {
            last = await query.fetchMore({ ...tab, queryId });
        } while (!last.done);
        expect(last).toMatchObject({ fetched: query.MAX_ROWS, limited: true });
    });

    it('脚本中间语句只保留第一批，出错时停在那一条', async () => {
        const { results, statementCount } = await query.executeQuery({
            ...tab,
            sql: 'select * from t1500; update x; select bad; select * from t5',
        });
        expect(statementCount).toBe(4);
        expect(results).toHaveLength(3);
        expect(results[0]).toMatchObject({
            fetched: 1000,
            done: true,
            truncated: true,
        });
        expect(results[1]).toMatchObject({ affectedRows: 3, done: true });
        expect(results[2]).toMatchObject({ index: 2, error: '语法错误' });
    });

    it('再次执行或关闭结果时释放上一个游标', async () => {
        const first = await query.executeQuery({
            ...tab,
            sql: 'select * from t5000',
        });
        await query.executeQuery({ ...tab, sql: 'select * from t5000' });
        expect(closedCursors).toBe(1);
        await expect(
            query.fetchMore({ ...tab, queryId: first.queryId })
        ).rejects.toThrow('结果已失效');
        const third = await query.executeQuery({
            ...tab,
            sql: 'select * from t5000',
        });
        await query.closeResult({ ...tab, queryId: third.queryId });
        expect(closedCursors).toBe(3);
    });

    it('只是结果开着时，取消就是关闭结果', async () => {
        const { queryId } = await query.executeQuery({
            ...tab,
            sql: 'select * from t5000',
        });
        await expect(query.cancelQuery(tab)).resolves.toEqual({
            status: 'idle',
        });
        expect(closedCursors).toBe(1);
        await expect(query.fetchMore({ ...tab, queryId })).rejects.toThrow(
            '结果已失效'
        );
    });

    it('没有语句时提示', async () => {
        await expect(
            query.executeQuery({ ...tab, sql: ' -- 只有注释\n' })
        ).rejects.toThrow('没有要执行的语句');
    });
});

// 假驱动：执行到 sleep 时一直等，直到被取消（stubborn 表示取消也不停）。
function slowDriver({ stubborn = false } = {}) {
    let stop: (error: Error) => void = () => {};
    const calls = { cancel: 0, closed: 0 };
    db.drivers.postgresql = {
        openSession: async () => ({
            alive: () => calls.closed === 0,
            cancel: async () => {
                calls.cancel += 1;
                if (!stubborn) stop(new Error('canceling statement'));
            },
            close: async () => {
                calls.closed += 1;
                stop(new Error('Connection terminated'));
            },
            openCursor: async (sql: string) => {
                if (sql.includes('sleep')) {
                    await new Promise((_, reject) => (stop = reject));
                }
                return {
                    columns: [],
                    affectedRows: 0,
                    read: async () => ({ rows: [], done: true }),
                    close: async () => {},
                };
            },
        }),
    };
    return calls;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('取消查询', () => {
    it('正在执行的语句被取消，脚本后面的语句不再执行', async () => {
        const calls = slowDriver();
        const running = query.executeQuery({
            ...tab,
            sql: 'select 1; select sleep; select 3',
        });
        await tick();
        await expect(query.cancelQuery(tab)).resolves.toEqual({
            status: 'cancelled',
        });
        const { results } = await running;
        expect(results).toHaveLength(2);
        expect(results[1]).toMatchObject({
            error: '查询已取消',
            cancelled: true,
        });
        expect(calls).toEqual({ cancel: 1, closed: 0 });
        // 会话保留，可以继续执行。
        await query.executeQuery({ ...tab, sql: 'select 4' });
    });

    it('规定时间内没停下就强制断开，下次执行重新连接', async () => {
        const calls = slowDriver({ stubborn: true });
        const running = query.executeQuery({ ...tab, sql: 'select sleep' });
        await tick();
        await expect(
            sessions.cancelTab(tab.owner, tab.tabId, { waitMs: 100 })
        ).resolves.toBe('forced');
        const { results } = await running;
        expect(results[0].error).toContain('已强制断开连接');
        expect(calls.closed).toBe(1);
        expect(sessions.sessionCount()).toBe(0);
    });

    it('没有会话时取消不报错', async () => {
        await expect(
            query.cancelQuery({ owner: 9, tabId: 'none' })
        ).resolves.toEqual({ status: 'idle' });
    });
});
