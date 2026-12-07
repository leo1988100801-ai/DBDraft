import { describe, expect, it } from 'vitest';
import { DatabaseType } from '@/lib/domain/database-type';
import type { DBTable } from '@/lib/domain/db-table';
import type { Diagram } from '@/lib/domain/diagram';
import {
    applyProposalItems,
    buildProposalItems,
    fieldTypeFromString,
    fieldTypeToString,
    parseChanges,
} from '../proposal';
import { runAiTool } from '../ai-tools';

const orders: DBTable = {
    id: 't-orders',
    name: 'orders',
    schema: 'public',
    x: 0,
    y: 0,
    color: '#8eb7ff',
    isView: false,
    createdAt: 1,
    indexes: [],
    fields: [
        {
            id: 'f-id',
            name: 'id',
            type: { id: 'bigint', name: 'bigint' },
            primaryKey: true,
            unique: true,
            nullable: false,
            createdAt: 1,
        },
        {
            id: 'f-amount',
            name: 'amount',
            type: { id: 'double_precision', name: 'double precision' },
            primaryKey: false,
            unique: false,
            nullable: true,
            createdAt: 1,
        },
    ],
};

const apply = (raw: unknown[], tables: DBTable[] = [orders]) => {
    const { changes, errors } = parseChanges(raw);
    expect(errors).toEqual([]);
    return applyProposalItems({
        tables,
        items: buildProposalItems(changes),
        databaseType: DatabaseType.POSTGRESQL,
    });
};

describe('parseChanges', () => {
    it('rejects unknown actions and missing fields', () => {
        const { errors } = parseChanges([
            { action: 'rename_db', table: 'x' },
            { action: 'create_table', table: 'y', fields: [] },
            { action: 'update_field', table: 'orders', field: 'amount' },
        ]);
        expect(errors).toHaveLength(3);
        expect(errors[0]).toContain('action 无效');
        expect(errors[1]).toContain('至少需要一个字段');
        expect(errors[2]).toContain('没有要改的内容');
    });
});

describe('applyProposalItems', () => {
    it('creates a table with fields, primary key index and extra index', () => {
        const result = apply([
            {
                action: 'create_table',
                table: 'order_items',
                comment: '订单明细',
                group: '订单',
                fields: [
                    { name: 'id', type: 'bigint', primaryKey: true },
                    { name: 'order_id', type: 'bigint', nullable: false },
                    { name: 'sku', type: 'varchar(64)', comment: '商品编码' },
                ],
                indexes: [{ columns: ['order_id'] }],
            },
        ]);
        expect(result.issues).toEqual([]);
        const created = result.tables.find((t) => t.name === 'order_items')!;
        expect(created.schema).toBe('public');
        expect(created.group).toBe('订单');
        expect(created.comments).toBe('订单明细');
        expect(created.x).toBeGreaterThan(orders.x);
        const sku = created.fields.find((f) => f.name === 'sku')!;
        expect(sku.type.name).toBe('varchar');
        expect(sku.characterMaximumLength).toBe('64');
        expect(sku.comments).toBe('商品编码');
        expect(created.fields[0].nullable).toBe(false);
        expect(created.indexes.some((i) => i.isPrimaryKey)).toBe(true);
        expect(
            created.indexes.find((i) => i.name === 'idx_order_items_order_id')
        ).toBeTruthy();
        expect(result.touchedTableIds).toEqual([created.id]);
    });

    it('updates a field type and keeps its id', () => {
        const result = apply([
            {
                action: 'update_field',
                table: 'orders',
                field: 'amount',
                changes: { type: 'numeric(18,2)', nullable: false },
            },
        ]);
        const amount = result.tables[0].fields.find(
            (f) => f.id === 'f-amount'
        )!;
        expect(amount.type.name).toBe('numeric');
        expect(amount.precision).toBe(18);
        expect(amount.scale).toBe(2);
        expect(amount.nullable).toBe(false);
        expect(orders.fields[1].type.name).toBe('double precision');
    });

    it('lets later items use tables created earlier in the batch', () => {
        const result = apply([
            {
                action: 'create_table',
                table: 'audit_log',
                fields: [{ name: 'ts', type: 'timestamptz' }],
            },
            {
                action: 'add_field',
                table: 'audit_log',
                field: { name: 'actor', type: 'text' },
            },
            {
                action: 'add_index',
                table: 'audit_log',
                index: { name: 'idx_actor', columns: ['actor'] },
            },
        ]);
        expect(result.issues).toEqual([]);
        const audit = result.tables.find((t) => t.name === 'audit_log')!;
        expect(audit.fields.map((f) => f.name)).toEqual(['ts', 'actor']);
        expect(audit.indexes.map((i) => i.name)).toContain('idx_actor');
    });

    it('reports conflicts instead of applying them', () => {
        const result = apply([
            {
                action: 'create_table',
                table: 'orders',
                fields: [{ name: 'id', type: 'int' }],
            },
            {
                action: 'add_field',
                table: 'orders',
                field: { name: 'AMOUNT', type: 'int' },
            },
            { action: 'drop_field', table: 'missing', field: 'x' },
        ]);
        expect(result.issues.map((i) => i.message)).toEqual([
            '表 orders 已存在',
            '字段 orders.AMOUNT 已存在',
            '表 missing 不存在',
        ]);
        expect(result.tables).toHaveLength(1);
    });

    it('drops a field from indexes and renames a table', () => {
        const withIndex: DBTable = {
            ...orders,
            indexes: [
                {
                    id: 'i1',
                    name: 'idx_amount',
                    unique: false,
                    fieldIds: ['f-amount'],
                    createdAt: 1,
                },
            ],
        };
        const result = apply(
            [
                { action: 'drop_field', table: 'orders', field: 'amount' },
                {
                    action: 'update_table',
                    table: 'public.orders',
                    newName: 'biz_order',
                    comment: '订单',
                },
            ],
            [withIndex]
        );
        expect(result.issues).toEqual([]);
        expect(result.tables[0].name).toBe('biz_order');
        expect(result.tables[0].comments).toBe('订单');
        expect(result.tables[0].fields).toHaveLength(1);
        expect(
            result.tables[0].indexes.find((i) => i.name === 'idx_amount')
        ).toBeUndefined();
    });
});

describe('relationships', () => {
    const items = [
        {
            action: 'create_table',
            table: 'order_items',
            fields: [
                { name: 'id', type: 'bigint', primaryKey: true },
                { name: 'order_id', type: 'bigint', nullable: false },
            ],
        },
        {
            action: 'add_relationship',
            table: 'order_items',
            field: 'order_id',
            toTable: 'orders',
        },
    ];

    it('links a new table to the referenced primary key', () => {
        const result = apply(items);
        expect(result.issues).toEqual([]);
        const child = result.tables.find((t) => t.name === 'order_items')!;
        expect(result.relationships).toHaveLength(1);
        expect(result.relationships[0]).toMatchObject({
            name: 'fk_order_items_order_id_orders',
            sourceTableId: 't-orders',
            sourceFieldId: 'f-id',
            targetTableId: child.id,
            targetFieldId: child.fields[1].id,
            sourceCardinality: 'one',
            targetCardinality: 'many',
        });
    });

    it('rejects duplicates and drops relationships by field', () => {
        const first = apply(items);
        const { changes } = parseChanges([items[1]]);
        const again = applyProposalItems({
            tables: first.tables,
            relationships: first.relationships,
            items: buildProposalItems(changes),
            databaseType: DatabaseType.POSTGRESQL,
        });
        expect(again.issues[0].message).toContain('已存在');

        const drop = parseChanges([
            {
                action: 'drop_relationship',
                table: 'order_items',
                field: 'order_id',
            },
        ]);
        const dropped = applyProposalItems({
            tables: first.tables,
            relationships: first.relationships,
            items: buildProposalItems(drop.changes),
            databaseType: DatabaseType.POSTGRESQL,
        });
        expect(dropped.issues).toEqual([]);
        expect(dropped.relationships).toEqual([]);
    });

    it('removes relationships of dropped fields and tables', () => {
        const first = apply(items);
        const { changes } = parseChanges([
            { action: 'drop_field', table: 'order_items', field: 'order_id' },
        ]);
        const result = applyProposalItems({
            tables: first.tables,
            relationships: first.relationships,
            items: buildProposalItems(changes),
            databaseType: DatabaseType.POSTGRESQL,
        });
        expect(result.relationships).toEqual([]);
    });

    it('needs toField when the referenced table has no single primary key', () => {
        const result = apply([
            {
                action: 'add_relationship',
                table: 'orders',
                field: 'amount',
                toTable: 'orders',
                toField: 'missing',
            },
        ]);
        expect(result.issues[0].message).toContain('不存在');
    });
});

describe('field types', () => {
    it('keeps ClickHouse types verbatim', () => {
        const ch = fieldTypeFromString(
            'LowCardinality(String)',
            DatabaseType.CLICKHOUSE
        );
        expect(ch.type).toEqual({
            id: 'lowcardinality(string)',
            name: 'LowCardinality(String)',
        });
        expect(
            fieldTypeToString(
                {
                    id: 'f',
                    name: 'f',
                    ...ch,
                    primaryKey: false,
                    unique: false,
                    nullable: false,
                    createdAt: 1,
                },
                DatabaseType.CLICKHOUSE
            )
        ).toBe('LowCardinality(String)');
    });

    it('round-trips MySQL decimal and varchar', () => {
        const decimal = fieldTypeFromString(
            'DECIMAL(18,2)',
            DatabaseType.MYSQL
        );
        expect(decimal.type.name).toBe('decimal');
        expect([decimal.precision, decimal.scale]).toEqual([18, 2]);
        const base = {
            id: 'f',
            name: 'f',
            primaryKey: false,
            unique: false,
            nullable: true,
            createdAt: 1,
        };
        expect(
            fieldTypeToString({ ...base, ...decimal }, DatabaseType.MYSQL)
        ).toBe('decimal(18,2)');
        const varchar = fieldTypeFromString('varchar(32)', DatabaseType.MYSQL);
        expect(
            fieldTypeToString({ ...base, ...varchar }, DatabaseType.MYSQL)
        ).toBe('varchar(32)');
    });

    it('drops MySQL modifiers the field model cannot hold', () => {
        const id = fieldTypeFromString('bigint unsigned', DatabaseType.MYSQL);
        expect(id.type).toEqual(
            fieldTypeFromString('bigint', DatabaseType.MYSQL).type
        );
        const money = fieldTypeFromString(
            'decimal(10,2) unsigned zerofill',
            DatabaseType.MYSQL
        );
        expect(money.type.name).toBe('decimal');
        expect([money.precision, money.scale]).toEqual([10, 2]);
    });

    it('strips ON UPDATE from defaults', () => {
        const { changes, errors } = parseChanges([
            {
                action: 'add_field',
                table: 'orders',
                field: {
                    name: 'updated_at',
                    type: 'datetime',
                    default: 'CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP',
                },
            },
        ]);
        expect(errors).toEqual([]);
        expect(changes[0]).toMatchObject({
            field: { default: 'CURRENT_TIMESTAMP' },
        });
    });
});

describe('runAiTool', () => {
    const diagram: Diagram = {
        id: 'd1',
        name: '订单中心',
        databaseType: DatabaseType.POSTGRESQL,
        tables: [{ ...orders, group: '订单', comments: '订单表' }],
        relationships: [],
        createdAt: new Date(),
        updatedAt: new Date(),
    };
    const context = (proposals: string[] = []) => ({
        diagram,
        addProposal: (summary: string) => proposals.push(summary),
    });

    it('lists tables and reads details', () => {
        const overview = JSON.parse(
            runAiTool('get_diagram_overview', {}, context()).text
        );
        expect(overview.groups).toEqual(['订单']);
        expect(overview.tables[0]).toMatchObject({
            name: 'public.orders',
            kind: 'table',
            fieldCount: 2,
        });
        const details = JSON.parse(
            runAiTool('get_tables', { tables: ['orders', 'nope'] }, context())
                .text
        );
        expect(details.tables[0].fields[1].type).toBe('double precision');
        expect(details.notFound).toEqual(['nope']);
    });

    it('registers only valid proposals', () => {
        const proposals: string[] = [];
        const bad = runAiTool(
            'propose_changes',
            {
                summary: '错误',
                changes: [{ action: 'drop_table', table: 'missing' }],
            },
            context(proposals)
        );
        expect(bad.isError).toBe(true);
        expect(bad.text).toContain('表 missing 不存在');
        const good = runAiTool(
            'propose_changes',
            {
                summary: '金额改为定点数',
                changes: [
                    {
                        action: 'update_field',
                        table: 'orders',
                        field: 'amount',
                        changes: { type: 'numeric(18,2)' },
                    },
                ],
            },
            context(proposals)
        );
        expect(good.isError).toBeUndefined();
        expect(proposals).toEqual(['金额改为定点数']);
    });
});
