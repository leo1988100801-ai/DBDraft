import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { splitTableName } from '@/lib/ai/db-tools';
import { DatabaseType } from '@/lib/domain/database-type';

const require = createRequire(import.meta.url);
const {
    createAiQuery,
    summarizeForModel,
    columnMatcher,
    MAX_MODEL_CHARS,
} = require('../../../../electron/db/ai-query.cjs');
const {
    normalizeAiOptions,
} = require('../../../../electron/connection-guard.cjs');

const result = (rows: unknown[][], extra = {}) => ({
    columns: [{ name: 'id' }, { name: 'phone' }, { name: 'note' }],
    rows,
    fetched: rows.length,
    done: true,
    ms: 12,
    ...extra,
});

const options = (patch = {}) => ({
    sampleRows: 0,
    excludeColumns: [],
    autoRun: false,
    ...patch,
});

describe('AI 查询：发给模型的内容', () => {
    it('默认只有列名、行数和耗时，没有行数据', () => {
        const out = summarizeForModel(
            result([[1, '13800000000', 'a']]),
            options()
        );
        expect(out.sentData).toBe(false);
        const sent = JSON.parse(out.modelText);
        expect(sent.columns).toEqual(['id', 'phone', 'note']);
        expect(sent.rowCount).toBe(1);
        expect(sent.sampleRows).toBeUndefined();
        expect(out.modelText).not.toContain('13800000000');
    });

    it('开启样本行时只带前 N 行，排除的列不带值', () => {
        const rows = Array.from({ length: 10 }, (_, i) => [
            i,
            `1380000000${i}`,
            'x',
        ]);
        const out = summarizeForModel(
            result(rows, { done: false, fetched: 1000 }),
            options({ sampleRows: 3, excludeColumns: ['PHONE'] })
        );
        expect(out.sentData).toBe(true);
        const sent = JSON.parse(out.modelText);
        expect(sent.sampleRows).toEqual([
            { id: 0, note: 'x' },
            { id: 1, note: 'x' },
            { id: 2, note: 'x' },
        ]);
        expect(sent.excludedColumns).toEqual(['phone']);
        expect(sent.moreRows).toBe(true);
        expect(out.modelText).not.toContain('13800000000');
    });

    it('单元格过长时截断，总长度不超过上限', () => {
        const long = 'z'.repeat(5000);
        const rows = Array.from({ length: 50 }, (_, i) => [i, '', long]);
        const out = summarizeForModel(
            result(rows),
            options({ sampleRows: 50 })
        );
        expect(out.modelText.length).toBeLessThanOrEqual(MAX_MODEL_CHARS);
        const sent = JSON.parse(out.modelText);
        expect(sent.sampleTruncated).toBe(true);
        expect(sent.sampleRows[0].note).toContain('（共 5000 字）');
    });

    it('报错时只带错误，并提示修正后重新提交', () => {
        const out = summarizeForModel(
            { error: 'column "nme" does not exist', ms: 3 },
            options({ sampleRows: 5 })
        );
        expect(out.sentData).toBe(false);
        expect(JSON.parse(out.modelText).error).toContain('nme');
    });

    it('排除的列支持 * 通配，不区分大小写', () => {
        const match = columnMatcher(['*phone*', 'id_card']);
        expect(match('mobile_PHONE_no')).toBe(true);
        expect(match('ID_CARD')).toBe(true);
        expect(match('id_card_type')).toBe(false);
        expect(match('a.b')).toBe(false);
    });
});

describe('AI 查询：连接选项', () => {
    it('行数限制在 0 到 50，生产连接不能自动执行', () => {
        expect(
            normalizeAiOptions(
                { sampleRows: 999, autoRun: true },
                { env: 'test' }
            )
        ).toEqual({ sampleRows: 50, excludeColumns: [], autoRun: true });
        expect(
            normalizeAiOptions(
                { sampleRows: -3, autoRun: true },
                { env: 'prod' }
            )
        ).toEqual({ sampleRows: 0, excludeColumns: [], autoRun: false });
        expect(
            normalizeAiOptions(
                { excludeColumns: [' phone ', 'phone', '', 7] },
                {}
            ).excludeColumns
        ).toEqual(['phone', '7']);
    });
});

describe('AI 查询：授权和语句检查', () => {
    const connection = {
        host: 'db.example.com',
        port: 5432,
        user: 'risk',
        database: 'risk',
        ref: { scope: 'project-p1', id: 'c1' },
    };
    const make = (grants: Record<string, unknown>) => {
        const getGrants = vi.fn(() => ({
            ai: false,
            stale: false,
            aiOptions: options(),
            ...grants,
        }));
        return {
            getGrants,
            ai: createAiQuery({
                getGrants,
                withSavedPassword: (c: unknown) => c,
            }),
        };
    };
    const request = (patch = {}) => ({
        owner: 1,
        cardId: 'card1',
        databaseType: 'postgresql',
        connection,
        guard: { env: 'test', readOnly: false },
        sql: 'select 1',
        ...patch,
    });

    it('没有允许 AI 使用的连接被拒绝；核对时用连接实际指向的地址', async () => {
        const { ai, getGrants } = make({ ai: false });
        await expect(ai.run(request())).rejects.toThrow('没有允许 AI 使用');
        expect(getGrants).toHaveBeenCalledWith('project-p1', 'c1', {
            env: 'test',
            readOnly: false,
            host: 'db.example.com',
            port: 5432,
            user: 'risk',
            database: 'risk',
        });
    });

    it('连接设置改过、授权失效时说明原因', async () => {
        const { ai } = make({ ai: false, stale: true });
        await expect(ai.run(request())).rejects.toThrow('重新勾选');
    });

    it('run_query 拦截写语句和多条语句，不连接数据库', async () => {
        const { ai } = make({ ai: true });
        await expect(ai.run(request({ sql: 'delete from t' }))).rejects.toThrow(
            '没有通过只读检查'
        );
        await expect(
            ai.run(request({ sql: 'select 1; select 2' }))
        ).rejects.toThrow('一次只能执行一条');
        await expect(ai.run(request({ sql: '  ' }))).rejects.toThrow(
            '没有要执行的语句'
        );
    });

    it('写入卡片：生产连接和只读连接都拒绝', async () => {
        const { ai } = make({ ai: true });
        await expect(
            ai.write(
                request({
                    sql: 'delete from t',
                    guard: { env: 'prod', readOnly: false },
                })
            )
        ).rejects.toThrow('生产连接只读');
        await expect(
            ai.write(
                request({
                    sql: 'delete from t',
                    guard: { env: 'test', readOnly: true },
                })
            )
        ).rejects.toThrow('该连接为只读');
    });

    it('执行计划：要求授权，多条语句和 ClickHouse 写语句不连接数据库就拒绝', async () => {
        const denied = make({ ai: false });
        await expect(denied.ai.explain(request())).rejects.toThrow(
            '没有允许 AI 使用'
        );
        const { ai } = make({ ai: true });
        await expect(
            ai.explain(request({ sql: 'select 1; select 2' }))
        ).rejects.toThrow('一次只能分析一条');
        await expect(
            ai.explain(
                request({
                    databaseType: 'clickhouse',
                    sql: 'alter table t delete where 1',
                })
            )
        ).rejects.toThrow('只能分析查询语句');
        await expect(
            ai.explain(request({ sql: 'explain analyze select 1' }))
        ).rejects.toThrow('不支持 ANALYZE 实际执行');
    });

    it('卡片标识要合法', async () => {
        const { ai } = make({ ai: true });
        await expect(ai.cancel({ owner: 1, cardId: '../x' })).rejects.toThrow(
            '卡片标识无效'
        );
    });
});

describe('AI 查询：表名拆分', () => {
    it('PostgreSQL 的 a.b 是模式.表，默认 public', () => {
        expect(
            splitTableName(DatabaseType.POSTGRESQL, 'member', {
                database: 'risk',
            })
        ).toEqual({ database: 'risk', schema: 'public', name: 'member' });
        expect(
            splitTableName(DatabaseType.POSTGRESQL, '"biz".member', {
                database: 'risk',
            })
        ).toEqual({ database: 'risk', schema: 'biz', name: 'member' });
    });

    it('MySQL、ClickHouse 的 a.b 是库.表', () => {
        expect(
            splitTableName(DatabaseType.CLICKHOUSE, 'logs.events', {
                database: 'default',
            })
        ).toEqual({ database: 'logs', name: 'events' });
        expect(
            splitTableName(DatabaseType.MYSQL, '`orders`', { database: 'shop' })
        ).toEqual({ database: 'shop', name: 'orders' });
    });
});
