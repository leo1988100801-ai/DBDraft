import { describe, expect, it } from 'vitest';
// project-file first: importing the metadata loader first hits an import cycle.
import {
    createProjectFile,
    parseProject,
    serializeProject,
} from '../project/project-file';
import { DatabaseType } from '@/lib/domain/database-type';
import type { Diagram } from '@/lib/domain/diagram';
import { loadFromDatabaseMetadata } from '@/lib/data/import-metadata/import';
import { loadDatabaseMetadata } from '@/lib/data/import-metadata/metadata-types/database-metadata';
import { getMySQLQuery } from '@/lib/data/import-metadata/scripts/mysql-script';
import { mariaDBQuery } from '@/lib/data/import-metadata/scripts/maria-script';
import { DatabaseEdition } from '@/lib/domain/database-edition';
import {
    compareSchemas,
    generateMigrationStatements,
    listTableDiffRows,
} from '../schema-compare';

type Col = [
    table: string,
    name: string,
    type: string,
    extra?: Record<string, unknown>,
];

const meta = (
    schema: string,
    cols: Col[],
    {
        pks,
        indexes = [],
        fks = [],
        tables,
    }: {
        pks: [string, string][];
        indexes?: Record<string, unknown>[];
        fks?: Record<string, unknown>[];
        tables: [string, string][];
    }
) =>
    JSON.stringify({
        fk_info: fks.map((f) => ({ schema, reference_schema: schema, ...f })),
        pk_info: pks.map(([table, column]) => ({
            schema,
            table,
            column,
            pk_def: `PRIMARY KEY (${column})`,
        })),
        columns: cols.map(([table, name, type, extra], i) => ({
            schema,
            table,
            name,
            type,
            ordinal_position: i + 1,
            nullable: true,
            character_maximum_length: null,
            precision: null,
            default: null,
            collation: '',
            comment: '',
            ...extra,
        })),
        indexes: indexes.map((x) => ({
            schema,
            cardinality: 0,
            size: null,
            direction: 'asc',
            column_position: 1,
            ...x,
        })),
        tables: tables.map(([table, comment]) => ({
            schema,
            table,
            rows: 10,
            type: 'BASE TABLE',
            engine: '',
            collation: '',
            comment,
        })),
        views: [],
        database_name: 'shop',
        version: 'x',
    });

const NN = { nullable: false };

const pgCols = (crdb: boolean): Col[] => [
    [
        'orders',
        'id',
        crdb ? 'bigint' : 'bigserial',
        crdb
            ? { ...NN, default: 'unique_rowid()', is_identity: true }
            : {
                  ...NN,
                  default: "nextval('orders_id_seq'::regclass)",
                  is_identity: true,
              },
    ],
    [
        'orders',
        'code',
        'character varying',
        { ...NN, character_maximum_length: '64', comment: '订单号' },
    ],
    [
        'orders',
        'status',
        'character varying',
        {
            character_maximum_length: '16',
            default: crdb
                ? "'pending':::STRING"
                : "'pending'::character varying",
        },
    ],
    [
        'orders',
        'amount',
        'numeric',
        {
            precision: { precision: 12, scale: 2 },
            default: crdb ? '0:::DECIMAL' : '0',
        },
    ],
    ['orders', 'tags', 'text', { is_array: true }],
    ['orders', 'payload', 'jsonb'],
    [
        'orders',
        'created_at',
        'timestamp with time zone',
        { ...NN, default: crdb ? 'now():::TIMESTAMPTZ' : 'now()' },
    ],
    ['orders', 'is_paid', 'boolean', { default: 'false' }],
    ['order_items', 'id', 'bigint', NN],
    ['order_items', 'order_id', 'bigint', NN],
    ['order_items', 'qty', crdb ? 'bigint' : 'integer', { default: '1' }],
];

const pgMeta = (crdb: boolean) =>
    meta('public', pgCols(crdb), {
        pks: [
            ['orders', 'id'],
            ['order_items', 'id'],
        ],
        indexes: [
            {
                table: 'orders',
                name: 'orders_pkey',
                column: 'id',
                index_type: crdb ? 'prefix' : 'btree',
                unique: true,
            },
            {
                table: 'orders',
                name: 'ux_orders_code',
                column: 'code',
                index_type: crdb ? 'prefix' : 'btree',
                unique: true,
            },
            {
                table: 'orders',
                name: 'ix_orders_payload',
                column: 'payload',
                index_type: crdb ? 'inverted' : 'gin',
                unique: false,
            },
            {
                table: 'orders',
                name: 'ix_orders_vec',
                column: 'tags',
                index_type: crdb ? 'inverted' : 'hnsw',
                unique: false,
            },
            {
                table: 'order_items',
                name: 'order_items_pkey',
                column: 'id',
                index_type: crdb ? 'prefix' : 'btree',
                unique: true,
            },
        ],
        fks: [
            {
                table: 'order_items',
                column: 'order_id',
                foreign_key_name: 'fk_items_order',
                reference_table: 'orders',
                reference_column: 'id',
                fk_def: 'FOREIGN KEY (order_id) REFERENCES orders(id)',
            },
        ],
        tables: [
            ['orders', '订单'],
            ['order_items', ''],
        ],
    });

const mysqlCols = (maria: boolean): Col[] => [
    ['orders', 'id', 'bigint unsigned', { ...NN, is_identity: true }],
    [
        'orders',
        'code',
        'varchar',
        { ...NN, character_maximum_length: '64', comment: '订单号' },
    ],
    ['orders', 'status', 'enum', { default: maria ? "'pending'" : 'pending' }],
    [
        'orders',
        'amount',
        'decimal',
        {
            precision: { precision: 12, scale: 2 },
            default: maria ? '0.00' : '0.00',
        },
    ],
    ['orders', 'note', 'text', maria ? { default: 'NULL' } : {}],
    ['orders', 'payload', 'json'],
    [
        'orders',
        'created_at',
        'datetime',
        { ...NN, default: maria ? 'current_timestamp()' : 'CURRENT_TIMESTAMP' },
    ],
    ['orders', 'is_paid', 'tinyint', { default: '0' }],
    ['order_items', 'id', 'bigint', { ...NN, is_identity: true }],
    ['order_items', 'order_id', 'bigint unsigned', NN],
    ['order_items', 'qty', 'int unsigned', { default: '1' }],
];

const mysqlMeta = (maria: boolean) =>
    meta('shop', mysqlCols(maria), {
        pks: [
            ['orders', 'id'],
            ['order_items', 'id'],
        ],
        indexes: [
            {
                table: 'orders',
                name: 'PRIMARY',
                column: 'id',
                index_type: 'btree',
                unique: true,
            },
            {
                table: 'orders',
                name: 'ux_orders_code',
                column: 'code',
                index_type: 'btree',
                unique: true,
            },
            {
                table: 'orders',
                name: 'ft_note',
                column: 'note',
                index_type: 'fulltext',
                unique: false,
            },
            {
                table: 'order_items',
                name: 'PRIMARY',
                column: 'id',
                index_type: 'btree',
                unique: true,
            },
            {
                table: 'order_items',
                name: 'fk_items_order',
                column: 'order_id',
                index_type: 'btree',
                unique: false,
            },
        ],
        fks: [
            {
                table: 'order_items',
                column: 'order_id',
                foreign_key_name: 'fk_items_order',
                reference_table: 'orders',
                reference_column: 'id',
                fk_def: 'FOREIGN KEY (order_id) REFERENCES orders(id) ON UPDATE RESTRICT ON DELETE CASCADE',
            },
        ],
        tables: [
            ['orders', '订单'],
            ['order_items', ''],
        ],
    });

const edit = (design: Diagram) => {
    const orders = design.tables!.find((t) => t.name === 'orders')!;
    const f = (name: string) => orders.fields.find((x) => x.name === name)!;
    f('code').characterMaximumLength = '128';
    f('id').comments = '主键';
    const items = design.tables!.find((t) => t.name === 'order_items')!;
    const qty = items.fields.find((x) => x.name === 'qty')!;
    qty.type = { ...qty.type, name: qty.type.name.replace(' unsigned', '') };
    f('status').comments = '状态';
    f('amount').precision = 14;
    f('amount').scale = 2;
    f('created_at').default = undefined;
    f('is_paid').nullable = false;
    orders.fields.push({
        ...f('code'),
        id: 'new-remark',
        name: 'remark',
        nullable: true,
        unique: false,
        primaryKey: false,
        comments: '备注',
        default: undefined,
    });
    orders.indexes.push({
        id: 'new-ix',
        name: 'ix_orders_created',
        unique: false,
        fieldIds: [f('created_at').id],
        createdAt: 0,
    });
};

const roundTrip = async (databaseType: DatabaseType, raw: string) => {
    const load = () =>
        loadFromDatabaseMetadata({
            databaseType,
            databaseMetadata: loadDatabaseMetadata(raw),
        });
    const project = createProjectFile({ name: 'shop', databaseType });
    project.diagram = { ...(await load()), id: project.diagram.id };
    const reopened = parseProject(serializeProject(project)).diagram;
    const db = await load();
    const identical = compareSchemas({ design: reopened, db });
    const design = structuredClone(reopened);
    edit(design);
    const statements = generateMigrationStatements(
        compareSchemas({ design, db })
    );
    return {
        reopened,
        identical: {
            statements: generateMigrationStatements(identical).length,
            changed: listTableDiffRows(identical).filter(
                (r) => r.status !== 'same'
            ).length,
        },
        sql: statements.filter((s) => s.executable).map((s) => s.sql),
        risks: statements.flatMap((s) =>
            (s.risks ?? []).map((r) => `${r.level}:${r.text}`)
        ),
    };
};

describe('import, save, reopen and compare', () => {
    it.each([
        ['PostgreSQL', DatabaseType.POSTGRESQL, pgMeta(false)],
        ['CockroachDB', DatabaseType.COCKROACHDB, pgMeta(true)],
        ['MySQL', DatabaseType.MYSQL, mysqlMeta(false)],
        ['MariaDB', DatabaseType.MARIADB, mysqlMeta(true)],
    ] as const)(
        '%s: reopens and matches its own database',
        async (_label, databaseType, raw) => {
            const { reopened, identical } = await roundTrip(databaseType, raw);
            expect(reopened.tables).toHaveLength(2);
            expect(reopened.relationships).toHaveLength(1);
            expect(identical).toEqual({ statements: 0, changed: 0 });
        }
    );

    it('PostgreSQL: unknown index methods are dropped, precision raise is not a rewrite', async () => {
        const { reopened, sql, risks } = await roundTrip(
            DatabaseType.POSTGRESQL,
            pgMeta(false)
        );
        const orders = reopened.tables!.find((t) => t.name === 'orders')!;
        expect(
            Object.fromEntries(orders.indexes.map((i) => [i.name, i.type]))
        ).toMatchObject({ ix_orders_payload: 'gin', ix_orders_vec: undefined });
        expect(sql).toContain(
            'ALTER TABLE "public"."orders" ALTER COLUMN "amount" TYPE numeric(14, 2) USING "amount"::numeric(14, 2);'
        );
        expect(risks.some((r) => r.includes('重写整张表'))).toBe(false);
    });

    it('CockroachDB: trivial type changes skip USING', async () => {
        const { sql } = await roundTrip(DatabaseType.COCKROACHDB, pgMeta(true));
        expect(sql).toContain(
            'ALTER TABLE "public"."orders" ALTER COLUMN "amount" TYPE numeric(14, 2);'
        );
        expect(sql).toContain(
            'ALTER TABLE "public"."orders" ALTER COLUMN "code" TYPE varchar(128);'
        );
    });

    it.each([DatabaseType.MYSQL, DatabaseType.MARIADB])(
        '%s: keeps UNSIGNED and flags signedness changes',
        async (databaseType) => {
            const { sql, risks } = await roundTrip(
                databaseType,
                mysqlMeta(databaseType === DatabaseType.MARIADB)
            );
            expect(sql).toContain(
                "ALTER TABLE `orders` MODIFY COLUMN `id` bigint unsigned NOT NULL AUTO_INCREMENT COMMENT '主键';"
            );
            expect(
                risks.some((r) =>
                    r.startsWith(
                        'high:有符号和无符号互转（int unsigned → int）'
                    )
                )
            ).toBe(true);
        }
    );

    it('reads UNSIGNED from information_schema on MySQL and MariaDB', () => {
        for (const query of [
            getMySQLQuery(),
            getMySQLQuery({ databaseEdition: DatabaseEdition.MYSQL_5_7 }),
            mariaDBQuery,
        ]) {
            expect(query).toContain("cols.column_type LIKE '%unsigned%'");
        }
    });
});
