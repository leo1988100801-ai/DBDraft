import { describe, expect, it } from 'vitest';
import { DatabaseType } from '@/lib/domain/database-type';
import type { Diagram } from '@/lib/domain/diagram';
import type { DBField } from '@/lib/domain/db-field';
import type { DBTable } from '@/lib/domain/db-table';
import type { ProjectSchemaMapEntry } from '@/lib/desktop/project/project-file';
import {
    localMinute,
    schemaMapDirectory,
    schemaSearchTerms,
    searchSchema,
    searchSchemaTool,
} from '../schema-search';
import type { MapDbState } from '../schema-map-db';
import { projectMemoryText } from '../project-memory';

let seq = 0;
const field = (
    name: string,
    type = 'bigint',
    extra: Partial<DBField> = {}
): DBField => ({
    id: `f${++seq}`,
    name,
    type: { id: type, name: type },
    primaryKey: false,
    unique: false,
    nullable: true,
    createdAt: 0,
    ...extra,
});

const table = (
    name: string,
    fields: DBField[],
    comments?: string
): DBTable => ({
    id: `t_${name}`,
    name,
    schema: 'public',
    x: 0,
    y: 0,
    fields,
    indexes: [],
    color: '',
    isView: false,
    createdAt: 0,
    comments,
});

const diagram: Diagram = {
    id: 'd',
    name: '测试',
    databaseType: DatabaseType.POSTGRESQL,
    tables: [
        table(
            'mbr_account',
            [
                field('id', 'bigint', { primaryKey: true }),
                field('nick_name', 'varchar', { comments: '昵称' }),
                field('created_at', 'timestamp'),
            ],
            '账户'
        ),
        table(
            'trade_order',
            [
                field('id', 'bigint', { primaryKey: true }),
                field('mbr_account_id'),
                field('status', 'int', { comments: '状态 1:待支付 2:已支付' }),
            ],
            '订单'
        ),
        table('sys_log', [field('id', 'bigint', { primaryKey: true })]),
    ],
    relationships: [],
    createdAt: new Date(0),
    updatedAt: new Date(0),
};

const entry = (
    t: string,
    domain: string,
    terms: string[],
    summary = ''
): ProjectSchemaMapEntry => ({
    table: t,
    fingerprint: 'x',
    summary,
    domain,
    terms,
    updatedAt: '2026-12-14T00:00:00.000Z',
});

const entries = [
    entry(
        'public.mbr_account',
        '会员',
        ['会员', '用户', '客户'],
        '注册会员账户'
    ),
    entry('public.trade_order', '交易', ['下单记录', '订单'], '一行是一笔订单'),
    entry('public.sys_log', '日志', ['操作日志']),
];

const dbState: MapDbState = {
    checkedAt: '2026-12-14T08:00:00.000Z',
    checks: [
        {
            connectionId: 'c0',
            connection: '坏连接',
            checkedAt: '2026-12-14T08:00:00.000Z',
            error: '连接超时',
            tables: {},
        },
        {
            connectionId: 'c1',
            connection: '测试库',
            checkedAt: '2026-12-14T08:00:00.000Z',
            tables: { 'public.trade_order': { rows: '百万级' } },
            diff: {
                designOnlyTables: ['public.sys_log'],
                dbOnlyTables: [],
                tables: [
                    {
                        table: 'public.trade_order',
                        designOnly: [],
                        dbOnly: ['pay_time'],
                        changed: [],
                    },
                ],
            },
        },
    ],
};

describe('库表地图搜索', () => {
    it('中文整词和两字词都参与匹配', () => {
        expect(schemaSearchTerms('会员积分 Order')).toEqual([
            '会员积分',
            '会员',
            '员积',
            '积分',
            'order',
        ]);
    });

    it('按业务词找到表，并说明原因', () => {
        const result = searchSchema(diagram, entries, undefined, {
            query: '客户',
        });
        if ('error' in result) throw new Error(result.error);
        expect(result.results[0]).toMatchObject({
            table: 'public.mbr_account',
            why: ['业务词「客户」'],
            domain: '会员',
            summary: '注册会员账户',
            primaryKey: ['id'],
            timeFields: ['created_at'],
        });
        expect(result.results).toHaveLength(1);
    });

    it('业务说法比关键词长时也能命中业务词', () => {
        const result = searchSchema(diagram, entries, undefined, {
            query: '最近的下单记录',
        });
        if ('error' in result) throw new Error(result.error);
        expect(result.results[0].table).toBe('public.trade_order');
    });

    it('带上状态字段、推断关系和真实库检查结果', () => {
        const result = searchSchema(diagram, entries, dbState, {
            query: '订单',
        });
        if ('error' in result) throw new Error(result.error);
        const [order] = result.results;
        expect(order).toMatchObject({
            table: 'public.trade_order',
            statusFields: [{ name: 'status' }],
            relations: [
                {
                    field: 'mbr_account_id',
                    references: 'public.mbr_account.id',
                    inferred: true,
                },
            ],
            db: { rows: '百万级' },
            dbDiff: { onlyInDb: ['pay_time'] },
        });
        expect(result.dbCheckedBy).toBe(
            `测试库，${localMinute('2026-12-14T08:00:00.000Z')}`
        );
        expect(localMinute('bad')).toBe('');
        const log = searchSchema(diagram, entries, dbState, {
            query: '日志',
        });
        if ('error' in log) throw new Error(log.error);
        expect(log.results[0]).toMatchObject({
            table: 'public.sys_log',
            notInDb: true,
        });
    });

    it('只传业务域时列出该域的表；都不传时报错', () => {
        const result = searchSchema(diagram, entries, undefined, {
            domain: '交易',
        });
        if ('error' in result) throw new Error(result.error);
        expect(result.results.map((r) => r.table)).toEqual([
            'public.trade_order',
        ]);
        const twoMembers = [
            entries[0],
            entries[1],
            entry('public.sys_log', '会员', []),
        ];
        const all = searchSchema(diagram, twoMembers, undefined, {
            domain: '会员',
        });
        const limited = searchSchema(diagram, twoMembers, undefined, {
            domain: '会员',
            limit: 1,
        });
        if ('error' in all || 'error' in limited) throw new Error();
        expect(all.results).toHaveLength(2);
        expect(limited.results).toHaveLength(1);
        expect(searchSchemaTool(diagram, entries, undefined, {}).isError).toBe(
            true
        );
    });

    it('还没生成语义部分时按表名和注释匹配，并提示', () => {
        const result = searchSchema(diagram, [], undefined, {
            query: 'account 昵称',
        });
        if ('error' in result) throw new Error(result.error);
        expect(result.results[0].table).toBe('public.mbr_account');
        expect(result.results[0].why).toEqual([
            '表名包含 account',
            '字段 nick_name',
        ]);
        expect(result.notes[0]).toContain('还没生成');
        const none = JSON.parse(
            searchSchemaTool(diagram, [], undefined, { query: '库存' }).text
        );
        expect(none.results).toEqual([]);
    });

    it('业务域目录随项目规范与记忆一起发送', () => {
        expect(schemaMapDirectory([])).toBe('');
        const text = schemaMapDirectory([
            ...entries,
            entry('public.mbr_level', '会员', []),
        ]);
        expect(text).toBe(
            '库表地图：共 4 张表，业务域：会员（2）、交易（1）、日志（1）。用户用业务说法提到表时，先用 search_schema 查找。'
        );
        expect(
            projectMemoryText({ enabled: true, schemaMap: { entries } })
        ).toContain('库表地图：共 3 张表');
        const huge = Array.from({ length: 400 }, (_, i) =>
            entry(`public.t${i}`, `业务域${i % 40}`, [])
        );
        const long = schemaMapDirectory(huge);
        expect(long).toContain('共 400 张表');
        expect(long).toContain('等 40 个');
        expect(long.match(/（\d+）/g)).toHaveLength(30);
        expect(long.length).toBeLessThan(600);
    });
});
