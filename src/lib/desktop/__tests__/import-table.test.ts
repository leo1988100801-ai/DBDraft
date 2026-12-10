import { describe, expect, it } from 'vitest';
import type { DBTable } from '@/lib/domain/db-table';
import type { DBRelationship } from '@/lib/domain/db-relationship';
import type { Diagram } from '@/lib/domain/diagram';
import { mergeImportedTable } from '../query/import-table';
import { qualifiedName, quoteIdent } from '../query/sql-ident';
import { DatabaseType } from '@/lib/domain/database-type';

const table = (
    id: string,
    name: string,
    fields: string[],
    schema?: string
): DBTable =>
    ({
        id,
        name,
        schema,
        x: 0,
        y: 0,
        fields: fields.map((f) => ({ id: `${id}.${f}`, name: f })),
        indexes: [],
        color: '',
        isView: false,
        createdAt: 0,
    }) as unknown as DBTable;

const rel = (
    id: string,
    from: [string, string],
    to: [string, string]
): DBRelationship =>
    ({
        id,
        name: id,
        sourceTableId: from[0],
        sourceFieldId: `${from[0]}.${from[1]}`,
        targetTableId: to[0],
        targetFieldId: `${to[0]}.${to[1]}`,
        sourceCardinality: 'many',
        targetCardinality: 'one',
        createdAt: 0,
    }) as unknown as DBRelationship;

describe('从对象树导入一张表', () => {
    const imported = {
        tables: [
            table('i-order', 'orders', ['id', 'user_id', 'shop_id'], 'public'),
            table('i-user', 'users', ['id'], 'public'),
            table('i-shop', 'shops', ['id'], 'public'),
        ],
        relationships: [
            rel('r1', ['i-order', 'user_id'], ['i-user', 'id']),
            rel('r2', ['i-order', 'shop_id'], ['i-shop', 'id']),
        ],
    } as unknown as Diagram;

    it('只加目标表，和关系图里已有表的关系换成已有表和字段', () => {
        const users = table('d-user', 'users', ['id'], 'public');
        const merged = mergeImportedTable({
            imported,
            target: { schema: 'public', name: 'orders' },
            existingTables: [users],
            existingRelationships: [],
        });
        expect(merged?.table.id).toBe('i-order');
        expect(merged?.relationships).toEqual([
            expect.objectContaining({
                sourceTableId: 'i-order',
                sourceFieldId: 'i-order.user_id',
                targetTableId: 'd-user',
                targetFieldId: 'd-user.id',
            }),
        ]);
    });

    it('关系图里的表没写模式时按表名对应；已有的关系不重复加', () => {
        const users = table('d-user', 'users', ['id']);
        const first = mergeImportedTable({
            imported,
            target: { schema: 'public', name: 'orders' },
            existingTables: [users],
            existingRelationships: [],
        });
        const again = mergeImportedTable({
            imported,
            target: { schema: 'public', name: 'orders' },
            existingTables: [users],
            existingRelationships: first!.relationships,
        });
        expect(first?.relationships).toHaveLength(1);
        expect(again?.relationships).toHaveLength(0);
    });

    it('读到的结构里没有目标表时返回空', () => {
        expect(
            mergeImportedTable({
                imported,
                target: { schema: 'other', name: 'orders' },
                existingTables: [],
                existingRelationships: [],
            })
        ).toBeNull();
    });
});

describe('生成 SQL 时的表名', () => {
    it('普通名字不加引号，大写、特殊字符和关键字加引号', () => {
        expect(quoteIdent(DatabaseType.POSTGRESQL, 'orders')).toBe('orders');
        expect(quoteIdent(DatabaseType.POSTGRESQL, 'Orders')).toBe('"Orders"');
        expect(quoteIdent(DatabaseType.POSTGRESQL, 'user')).toBe('"user"');
        expect(quoteIdent(DatabaseType.POSTGRESQL, 'a"b')).toBe('"a""b"');
        expect(quoteIdent(DatabaseType.MYSQL, 'Orders')).toBe('Orders');
        expect(quoteIdent(DatabaseType.MYSQL, 'order')).toBe('`order`');
        expect(quoteIdent(DatabaseType.CLICKHOUSE, '订单')).toBe('`订单`');
    });

    it('PostgreSQL 省略 public；MySQL、ClickHouse 只在不是默认库时写库名', () => {
        expect(
            qualifiedName(DatabaseType.POSTGRESQL, {
                schema: 'public',
                name: 't',
            })
        ).toBe('t');
        expect(
            qualifiedName(DatabaseType.POSTGRESQL, {
                schema: 'risk',
                name: 't',
            })
        ).toBe('risk.t');
        expect(
            qualifiedName(
                DatabaseType.CLICKHOUSE,
                { database: 'default', name: 't' },
                'default'
            )
        ).toBe('t');
        expect(
            qualifiedName(
                DatabaseType.MYSQL,
                { database: 'log', name: 't' },
                'app'
            )
        ).toBe('log.t');
    });
});
