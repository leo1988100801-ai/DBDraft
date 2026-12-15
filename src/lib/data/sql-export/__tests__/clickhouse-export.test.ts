import { describe, expect, it } from 'vitest';
import { exportBaseSQL } from '../export-sql-script';
import {
    maskClickHouseEngineSecrets,
    restoreClickHouseType,
} from '../export-per-type/clickhouse';
import { DatabaseType } from '@/lib/domain/database-type';
import type { Diagram } from '@/lib/domain/diagram';
import type { DBTable } from '@/lib/domain/db-table';
import type { DBField } from '@/lib/domain/db-field';

let idCounter = 0;
const id = () => `id-${++idCounter}`;

const field = (overrides: Partial<DBField>): DBField => ({
    id: id(),
    name: 'f',
    type: { id: 'string', name: 'String' },
    primaryKey: false,
    nullable: false,
    unique: false,
    createdAt: 0,
    ...overrides,
});

const table = (overrides: Partial<DBTable>): DBTable => ({
    id: id(),
    name: 't',
    schema: 'default',
    x: 0,
    y: 0,
    fields: [],
    indexes: [],
    color: '#000',
    isView: false,
    createdAt: 0,
    ...overrides,
});

const exportCH = (tables: DBTable[], extra: Partial<Diagram> = {}) =>
    exportBaseSQL({
        diagram: {
            id: 'd',
            name: 'd',
            databaseType: DatabaseType.CLICKHOUSE,
            tables,
            relationships: [],
            createdAt: new Date(),
            updatedAt: new Date(),
            ...extra,
        },
        targetDatabaseType: DatabaseType.CLICKHOUSE,
    });

describe('ClickHouse SQL export', () => {
    it('writes back the imported engine clause and the table comment', () => {
        const sql = exportCH([
            table({
                name: 'kline',
                comments: "K 线'表",
                engine: 'ReplacingMergeTree(ver) PARTITION BY toYYYYMM(ts) ORDER BY (symbol, ts) SETTINGS index_granularity = 8192',
                fields: [
                    field({ name: 'symbol', primaryKey: true }),
                    field({
                        name: 'ts',
                        type: {
                            id: 'dt',
                            name: "DateTime64(3, 'Asia/Shanghai')",
                        },
                        primaryKey: true,
                    }),
                    field({
                        name: 'note',
                        type: { id: 'n', name: 'Nullable(String)' },
                        nullable: true,
                        comments: '备注',
                    }),
                ],
            }),
        ]);
        expect(sql).toContain('CREATE DATABASE IF NOT EXISTS `default`;');
        expect(sql).toContain(
            [
                'CREATE TABLE IF NOT EXISTS `default`.`kline`',
                '(',
                '    `symbol` String,',
                "    `ts` DateTime64(3, 'Asia/Shanghai'),",
                "    `note` Nullable(String) COMMENT '备注'",
                ')',
                'ENGINE = ReplacingMergeTree(ver) PARTITION BY toYYYYMM(ts) ORDER BY (symbol, ts) SETTINGS index_granularity = 8192',
                "COMMENT 'K 线''表';",
            ].join('\n')
        );
        expect(sql).not.toMatch(/NOT NULL|PRIMARY KEY|COMMENT ON/);
    });

    it('falls back to MergeTree ordered by the primary key', () => {
        const sql = exportCH([
            table({
                fields: [
                    field({
                        name: 'id',
                        type: { id: 'u', name: 'uint64' },
                        primaryKey: true,
                    }),
                    field({ name: 'name' }),
                ],
            }),
            table({ name: 'no_pk', fields: [field({ name: 'x' })] }),
        ]);
        expect(sql).toContain('    `id` UInt64,');
        expect(sql).toContain('ENGINE = MergeTree\nORDER BY (`id`);');
        expect(sql).toContain('ENGINE = MergeTree\nORDER BY tuple();');
        expect(sql).toContain('-- 引擎和排序键没有记录');
    });

    it('formats types, nullability and defaults for fields added in the editor', () => {
        const sql = exportCH([
            table({
                fields: [
                    field({ name: 'id', primaryKey: true, nullable: true }),
                    field({
                        name: 'a',
                        type: { id: 's', name: 'string' },
                        nullable: true,
                    }),
                    field({
                        name: 'b',
                        type: { id: 'd', name: 'decimal' },
                        precision: 18,
                        scale: 4,
                    }),
                    field({
                        name: 'c',
                        type: { id: 'fs', name: 'fixedstring' },
                        characterMaximumLength: '8',
                    }),
                    field({
                        name: 'tags',
                        type: { id: 'arr', name: 'Array(String)' },
                        nullable: true,
                    }),
                    field({ name: 'd', default: 'abc' }),
                    field({
                        name: 'e',
                        type: { id: 'dt', name: 'DateTime' },
                        default: 'now()',
                    }),
                    field({ name: 'f', default: 'MATERIALIZED lower(d)' }),
                ],
            }),
        ]);
        expect(sql).toContain('    `id` String,');
        expect(sql).toContain('    `a` Nullable(String),');
        expect(sql).toContain('    `b` Decimal(18, 4),');
        expect(sql).toContain('    `c` FixedString(8),');
        expect(sql).toContain('    `tags` Array(String),');
        expect(sql).toContain("    `d` String DEFAULT 'abc',");
        expect(sql).toContain('    `e` DateTime DEFAULT now(),');
        expect(sql).toContain('    `f` String MATERIALIZED lower(d)\n');
    });

    it('skips views, notes skip indexes and relationships', () => {
        const idField = field({ name: 'id', primaryKey: true });
        const t = table({
            name: 'events',
            engine: 'MergeTree ORDER BY id',
            fields: [idField],
            indexes: [
                {
                    id: id(),
                    name: 'idx_id',
                    unique: false,
                    fieldIds: [idField.id],
                    createdAt: 0,
                },
            ],
        });
        const sql = exportCH(
            [t, table({ name: 'v_events', isView: true, fields: [field({})] })],
            {
                relationships: [
                    {
                        id: 'r',
                        name: 'r',
                        sourceTableId: t.id,
                        targetTableId: t.id,
                        sourceFieldId: idField.id,
                        targetFieldId: idField.id,
                        sourceCardinality: 'one',
                        targetCardinality: 'many',
                        createdAt: 0,
                    },
                ],
            }
        );
        expect(sql).not.toContain('v_events');
        expect(sql).toContain(
            '-- 跳数索引 idx_id（id）的类型没有记录，需要时手动添加：ALTER TABLE `default`.`events` ADD INDEX `idx_id` `id` TYPE minmax GRANULARITY 1;'
        );
        expect(sql).toContain('-- ClickHouse 不支持外键，关系没有导出');
        expect(sql).not.toContain('FOREIGN KEY');
    });

    it('masks access keys in engine arguments', () => {
        expect(
            maskClickHouseEngineSecrets(
                "S3('https://b.oss.example.com/a/*.parquet', 'LTAIxxxxxxxxxxxxxxxx', '[HIDDEN]', 'Parquet')"
            )
        ).toBe(
            "S3('https://b.oss.example.com/a/*.parquet', '<AccessKeyId>', '<AccessKeySecret>', 'Parquet')"
        );
        expect(
            maskClickHouseEngineSecrets(
                "OSS('https://x', 'AKIAXXXXXXXXXXXXXXXX', 'plainSecretValue') SETTINGS a = 1"
            )
        ).toBe(
            "OSS('https://x', '<AccessKeyId>', '<AccessKeySecret>') SETTINGS a = 1"
        );
        const merge =
            "ReplacingMergeTree('/clickhouse/{shard}/t', '{replica}') ORDER BY id";
        expect(maskClickHouseEngineSecrets(merge)).toBe(merge);

        const sql = exportCH([
            table({
                engine: "S3('https://x', 'LTAIxxxxxxxxxxxxxxxx', '[HIDDEN]', 'CSV')",
                fields: [field({ name: 'a' })],
            }),
        ]);
        expect(sql).toContain(
            "ENGINE = S3('https://x', '<AccessKeyId>', '<AccessKeySecret>', 'CSV')"
        );
        expect(sql).not.toContain('LTAI');
    });

    it('restores type and time zone case', () => {
        expect(
            restoreClickHouseType("nullable(datetime64(3, 'asia/shanghai'))")
        ).toBe("Nullable(DateTime64(3, 'Asia/Shanghai'))");
        expect(restoreClickHouseType('lowcardinality(string)')).toBe(
            'LowCardinality(String)'
        );
        expect(restoreClickHouseType("Enum8('a' = 1)")).toBe("Enum8('a' = 1)");
    });
});
