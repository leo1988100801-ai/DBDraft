import { describe, expect, it } from 'vitest';
import { DatabaseType } from '@/lib/domain/database-type';
import type { Diagram } from '@/lib/domain/diagram';
import type { DBField } from '@/lib/domain/db-field';
import type { DBTable } from '@/lib/domain/db-table';
import {
    compareSchemas,
    generateMigrationSQL,
    generateMigrationStatements,
} from '../schema-compare';

const field = (
    id: string,
    name: string,
    type: string,
    extra: Partial<DBField> = {}
): DBField => ({
    id,
    name,
    type: { id: type.toLowerCase(), name: type },
    primaryKey: false,
    unique: false,
    nullable: true,
    createdAt: 0,
    ...extra,
});

const table = (
    id: string,
    name: string,
    schema: string,
    fields: DBField[],
    extra: Partial<DBTable> = {}
): DBTable => ({
    id,
    name,
    schema,
    x: 0,
    y: 0,
    fields,
    indexes: [],
    color: '#ccc',
    isView: false,
    createdAt: 0,
    ...extra,
});

interface Types {
    id: string;
    str: string;
    strLen?: string;
    dec: string;
    time: string;
    text: string;
    int: string;
    big: string;
    nullable?: (type: string) => string;
}

const sqlTypes: Types = {
    id: 'bigint',
    str: 'varchar',
    strLen: '64',
    dec: 'numeric',
    time: 'timestamp',
    text: 'text',
    int: 'int',
    big: 'bigint',
};
const mysqlTypes: Types = {
    ...sqlTypes,
    dec: 'decimal',
    time: 'datetime',
};
const clickhouseTypes: Types = {
    id: 'UInt64',
    str: 'String',
    dec: 'Decimal(12, 2)',
    time: 'DateTime',
    text: 'String',
    int: 'Int32',
    big: 'Int64',
    nullable: (type) => `Nullable(${type})`,
};

/** The same set of changes in every dialect's own types. */
const scenario = (databaseType: DatabaseType, k: Types, schema: string) => {
    const nullable = k.nullable ?? ((type: string) => type);
    const len = (value: string) =>
        k.strLen ? { characterMaximumLength: value } : {};
    const decimal = (precision: number, scale: number) =>
        k.dec.includes('(') ? {} : { precision, scale };
    const diagram = (
        id: string,
        tables: DBTable[],
        relationships: Diagram['relationships'] = []
    ): Diagram => ({
        id,
        name: id,
        databaseType,
        tables,
        relationships,
        createdAt: new Date(0),
        updatedAt: new Date(0),
    });

    const design = diagram(
        '设计',
        [
            table(
                'o',
                'orders',
                schema,
                [
                    field('o1', 'id', k.id, {
                        primaryKey: true,
                        nullable: false,
                    }),
                    field('o2', 'code', k.str, {
                        ...len('32'),
                        nullable: false,
                        comments: '订单号',
                    }),
                    field('o3', 'amount', k.dec, {
                        ...decimal(10, 1),
                        default: '0',
                    }),
                    field('o4', 'qty', k.int),
                    field('o5', 'created_at', k.time, { nullable: false }),
                    field('o6', 'note', nullable(k.text), {
                        comments: "客户's 备注",
                    }),
                ],
                {
                    comments: '订单表',
                    indexes: [
                        {
                            id: 'ix1',
                            name: 'ux_orders_code',
                            unique: true,
                            fieldIds: ['o2'],
                            createdAt: 0,
                        },
                    ],
                }
            ),
            table('i', 'order_items', schema, [
                field('i1', 'id', k.id, { primaryKey: true, nullable: false }),
                field('i2', 'order_id', k.id, { nullable: false }),
                field('i3', 'price', k.dec, {
                    ...decimal(12, 2),
                    default: '0',
                }),
            ]),
        ],
        [
            {
                id: 'r1',
                name: 'fk_items_order',
                sourceSchema: schema,
                sourceTableId: 'i',
                targetSchema: schema,
                targetTableId: 'o',
                sourceFieldId: 'i2',
                targetFieldId: 'o1',
                sourceCardinality: 'many',
                targetCardinality: 'one',
                createdAt: 0,
            },
        ]
    );
    const db = diagram('db', [
        table('bo', 'orders', schema, [
            field('b1', 'id', k.id, { primaryKey: true, nullable: false }),
            field('b2', 'code', k.str, { ...len('64') }),
            field('b3', 'amount', k.dec, { ...decimal(12, 2) }),
            field('b4', 'qty', k.big),
            field('b5', 'legacy_flag', k.int),
            field('b6', 'note', nullable(k.text)),
        ]),
        table('bl', 'audit_log', schema, [
            field('l1', 'id', k.id, { primaryKey: true, nullable: false }),
        ]),
    ]);
    const comparison = compareSchemas({ design, db });
    const statements = generateMigrationStatements(comparison);
    return {
        sql: generateMigrationSQL(comparison),
        executable: statements
            .filter((s) => s.executable && s.sql)
            .map((s) => s.sql),
        risks: statements.flatMap((s) =>
            (s.risks ?? []).map((r) => `${r.level}:${r.text}`)
        ),
    };
};

const hasRisk = (risks: string[], pattern: RegExp) =>
    risks.some((r) => pattern.test(r));

describe('migration across dialects', () => {
    it('never executes DROP on any dialect', () => {
        (
            [
                [DatabaseType.POSTGRESQL, sqlTypes, 'public'],
                [DatabaseType.COCKROACHDB, sqlTypes, 'public'],
                [DatabaseType.MYSQL, mysqlTypes, 'shop'],
                [DatabaseType.MARIADB, mysqlTypes, 'shop'],
                [DatabaseType.CLICKHOUSE, clickhouseTypes, 'shop'],
            ] as const
        ).forEach(([databaseType, k, schema]) => {
            const { sql, executable } = scenario(databaseType, k, schema);
            expect(executable.join('\n')).not.toMatch(/\bDROP\b/);
            expect(sql).toMatch(/^-- .*DROP TABLE .*audit_log/m);
            expect(sql).toMatch(/^-- .*DROP COLUMN .*legacy_flag/m);
        });
    });

    it('PostgreSQL: skips CREATE SCHEMA for existing schemas', () => {
        const { executable, risks } = scenario(
            DatabaseType.POSTGRESQL,
            sqlTypes,
            'public'
        );
        const all = executable.join('\n');
        expect(all).not.toContain('CREATE SCHEMA');
        expect(all).toContain('CREATE TABLE "public"."order_items"');
        expect(all).toContain(
            'ALTER TABLE "public"."orders" ALTER COLUMN "code" TYPE varchar(32) USING "code"::varchar(32);'
        );
        expect(all).toContain(
            'ALTER TABLE "public"."order_items" ADD CONSTRAINT "fk_items_order" FOREIGN KEY ("order_id") REFERENCES "public"."orders" ("id");'
        );
        expect(hasRisk(risks, /^high:整数范围变小/)).toBe(true);
        expect(hasRisk(risks, /^high:精度从 12 降到 10/)).toBe(true);
        expect(hasRisk(risks, /^high:小数位从 2 减到 1/)).toBe(true);
        expect(hasRisk(risks, /CONCURRENTLY/)).toBe(true);
    });

    it('PostgreSQL: keeps CREATE SCHEMA for a new schema', () => {
        const { executable } = scenario(
            DatabaseType.POSTGRESQL,
            sqlTypes,
            'public'
        );
        const withNewSchema = generateMigrationStatements(
            compareSchemas({
                design: {
                    id: 'd',
                    name: 'd',
                    databaseType: DatabaseType.POSTGRESQL,
                    tables: [
                        table('n', 'events', 'audit', [
                            field('n1', 'id', 'bigint'),
                        ]),
                    ],
                    relationships: [],
                    createdAt: new Date(0),
                    updatedAt: new Date(0),
                },
                db: {
                    id: 'b',
                    name: 'b',
                    databaseType: DatabaseType.POSTGRESQL,
                    tables: [
                        table('x', 'orders', 'public', [
                            field('x1', 'id', 'bigint'),
                        ]),
                    ],
                    relationships: [],
                    createdAt: new Date(0),
                    updatedAt: new Date(0),
                },
            })
        );
        expect(executable.length).toBeGreaterThan(0);
        expect(withNewSchema[0].sql).toContain(
            'CREATE SCHEMA IF NOT EXISTS "audit";'
        );
    });

    it('CockroachDB: uses its own risk texts and treats INT as INT8', () => {
        const { executable, risks } = scenario(
            DatabaseType.COCKROACHDB,
            sqlTypes,
            'public'
        );
        expect(executable.join('\n')).not.toContain('CREATE SCHEMA');
        expect(hasRisk(risks, /PostgreSQL|CONCURRENTLY/)).toBe(false);
        expect(
            hasRisk(risks, /enable_experimental_alter_column_type_general/)
        ).toBe(true);
        expect(hasRisk(risks, /CockroachDB 在线建索引/)).toBe(true);
        expect(hasRisk(risks, /整数范围变小/)).toBe(false);
        expect(hasRisk(risks, /^high:长度从 64 缩短到 32/)).toBe(true);
    });

    it.each([DatabaseType.MYSQL, DatabaseType.MARIADB])(
        '%s: creates tables in the connected database',
        (databaseType) => {
            const { executable, risks } = scenario(
                databaseType,
                mysqlTypes,
                'shop'
            );
            const all = executable.join('\n');
            expect(all).not.toContain('CREATE DATABASE');
            expect(all).not.toContain('`shop`.');
            expect(all).toContain('CREATE TABLE IF NOT EXISTS `order_items`');
            expect(all).toContain(
                "ALTER TABLE `orders` MODIFY COLUMN `code` varchar(32) NOT NULL COMMENT '订单号';"
            );
            expect(all).toContain(
                "ALTER TABLE `orders` MODIFY COLUMN `note` text NULL COMMENT '客户''s 备注';"
            );
            expect(all).toContain(
                'ALTER TABLE `orders` ADD COLUMN `created_at` datetime NOT NULL AFTER `qty`;'
            );
            expect(hasRisk(risks, /^high:NOT NULL 的日期时间字段/)).toBe(true);
            expect(hasRisk(risks, /^high:小数位从 2 减到 1/)).toBe(true);
            expect(hasRisk(risks, /^medium:MySQL 修改字段类型/)).toBe(true);
        }
    );

    it('ClickHouse: no indexes or foreign keys, comments via COMMENT COLUMN', () => {
        const { executable, risks } = scenario(
            DatabaseType.CLICKHOUSE,
            clickhouseTypes,
            'shop'
        );
        const all = executable.join('\n');
        expect(all).toContain('CREATE TABLE `shop`.`order_items`');
        expect(all).toContain('ENGINE = MergeTree');
        expect(all).not.toMatch(/INDEX|FOREIGN KEY/);
        expect(all).toContain(
            "ALTER TABLE `shop`.`orders` COMMENT COLUMN `note` '客户''s 备注';"
        );
        expect(all).toContain(
            'ALTER TABLE `shop`.`orders` MODIFY COLUMN `qty` Int32;'
        );
        expect(all).toContain(
            "ALTER TABLE `shop`.`orders` MODIFY COMMENT '订单表';"
        );
        expect(hasRisk(risks, /^high:整数范围变小（Int64 → Int32）/)).toBe(
            true
        );
        expect(hasRisk(risks, /mutation/)).toBe(true);
    });

    const clickhouseChange = (from: DBField[], to: DBField[]) => {
        const diagram = (id: string, fields: DBField[]): Diagram => ({
            id,
            name: id,
            databaseType: DatabaseType.CLICKHOUSE,
            tables: [table('t', 'logs', 'default', fields)],
            relationships: [],
            createdAt: new Date(0),
            updatedAt: new Date(0),
        });
        const statements = generateMigrationStatements(
            compareSchemas({ design: diagram('d', to), db: diagram('b', from) })
        );
        return {
            sql: statements.filter((s) => s.executable).map((s) => s.sql),
            risks: statements.flatMap((s) =>
                (s.risks ?? []).map((r) => `${r.level}:${r.text}`)
            ),
        };
    };

    it('ClickHouse: flags precision, nullability, signedness and key columns', () => {
        const key = field('k', 'day', 'Date', {
            primaryKey: true,
            nullable: false,
        });
        const { risks } = clickhouseChange(
            [
                key,
                field('a', 'price', 'Decimal(20, 10)'),
                field('b', 'ts', "DateTime64(3, 'UTC')"),
                field('c', 'memo', 'Nullable(String)'),
                field('d', 'qty', 'Int64'),
                field('e', 'amount', 'Decimal64(6)'),
            ],
            [
                { ...key, type: { id: 'date32', name: 'Date32' } },
                field('a', 'price', 'Decimal(20, 8)'),
                field('b', 'ts', "DateTime64(0, 'UTC')"),
                field('c', 'memo', 'String', { nullable: false }),
                field('d', 'qty', 'UInt64'),
                field('e', 'amount', 'Decimal(12, 6)'),
            ]
        );
        expect(risks).toEqual(
            expect.arrayContaining([
                'high:这一列在排序键 / 主键里，ClickHouse 一般不允许修改它的类型，执行会失败，通常需要重建表',
                'high:小数位从 10 减到 8，已有数据会被截断',
                'high:时间精度从 3 位降到 0 位小数秒，已有数据的精度会丢失',
                'high:去掉 Nullable：已有 NULL 值时执行会失败',
                'high:有符号和无符号互转（Int64 → UInt64），负数或超出范围的值会被改写',
                'high:整数位从 12 位减到 6 位（Decimal64(6) → Decimal(12, 6)），超出范围的值会执行失败',
            ])
        );
        expect(hasRisk(risks, /^high:整数范围变小/)).toBe(false);
    });

    it('ClickHouse: keeps MATERIALIZED / ALIAS columns as they are', () => {
        const materialized = field('m', 'month', 'UInt32', {
            nullable: false,
            default: 'MATERIALIZED toYYYYMM(ts)',
        });
        const added = field('n', 'day', 'Date', {
            nullable: false,
            default: 'ALIAS toDate(ts)',
        });
        const keep = clickhouseChange(
            [materialized],
            [{ ...materialized, comments: '月份' }, added]
        );
        expect(keep.sql).toEqual([
            'ALTER TABLE `default`.`logs` ADD COLUMN `day` Date ALIAS toDate(ts) AFTER `month`;',
            "ALTER TABLE `default`.`logs` COMMENT COLUMN `month` '月份';",
        ]);
        expect(keep.risks).toEqual([]);

        const toDefault = clickhouseChange(
            [materialized],
            [{ ...materialized, default: 'toYYYYMM(ts)' }]
        );
        expect(toDefault.sql).toEqual([
            'ALTER TABLE `default`.`logs` MODIFY COLUMN `month` UInt32 DEFAULT toYYYYMM(ts);',
        ]);
        expect(
            hasRisk(
                toDefault.risks,
                /^high:列的种类从 MATERIALIZED 改为 DEFAULT/
            )
        ).toBe(true);

        const removed = clickhouseChange(
            [materialized],
            [{ ...materialized, default: undefined }]
        );
        expect(removed.sql).toEqual([
            'ALTER TABLE `default`.`logs` MODIFY COLUMN `month` REMOVE MATERIALIZED;',
        ]);
    });
});
