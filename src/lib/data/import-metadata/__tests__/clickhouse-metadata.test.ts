import { describe, it, expect } from 'vitest';
import { isStringMetadataJson } from '../utils';
import { clickhouseQuery } from '../scripts/clickhouse-script';
import { createTablesFromMetadata } from '../import/tables';
import type { DatabaseMetadata } from '../metadata-types/database-metadata';
import { DatabaseType } from '@/lib/domain/database-type';
import { dbIndexSchema } from '@/lib/domain/db-index';

// Shaped like the output of clickhouseQuery for a small database.
const sampleOutput = `{
        "fk_info": [],"pk_info": [{"schema":"default","table":"kline_test","column":"symbol","pk_def":"PRIMARY KEY(symbol)"}],"columns": [{"schema":"default","table":"kline_test","name":"symbol","ordinal_position":1,"type":"String","nullable":false,"default":null,"comment":"交易对"},{"schema":"default","table":"kline_test","name":"note","ordinal_position":2,"type":"Nullable(String)","nullable":true,"default":"'a\\"b'","comment":"含 \\"引号\\""}], "indexes": [{"schema":"default","table":"kline_test","name":"idx_symbol","column":"symbol","index_type":"","cardinality":null,"size":null,"unique":false,"direction":"asc","column_position":1}], "tables":[{"schema":"default","table":"kline_test","rows":50679,"type":"TABLE","engine":"ReplacingMergeTree","collation":"","size":1592957,"comment":""}], "views":[], "database_name": "default", "version": "24.8.1.1"}`;

describe('ClickHouse metadata script', () => {
    it('produces output that passes metadata validation', () => {
        expect(isStringMetadataJson(sampleOutput)).toBe(true);
    });

    it('tells views and materialized views apart by table type', () => {
        const metadata = JSON.parse(sampleOutput) as DatabaseMetadata;
        metadata.tables.push(
            { ...metadata.tables[0], table: 'v_kline', type: 'VIEW' },
            {
                ...metadata.tables[0],
                table: 'mv_kline',
                type: 'MATERIALIZED VIEW',
            }
        );
        const tables = createTablesFromMetadata({
            databaseMetadata: metadata,
            databaseType: DatabaseType.CLICKHOUSE,
        });
        const kind = (name: string) => {
            const table = tables.find((t) => t.name === name);
            return [table?.isView, table?.isMaterializedView];
        };
        expect(kind('kline_test')).toEqual([false, false]);
        expect(kind('v_kline')).toEqual([true, false]);
        expect(kind('mv_kline')).toEqual([true, true]);
    });

    it('emits nullable and index fields in the validated shape', () => {
        expect(clickhouseQuery).not.toContain(`"nullable":"`);
        expect(clickhouseQuery).toContain(`"column_position":1`);
        expect(clickhouseQuery).toContain(
            'toJSONString(col.default_expression)'
        );
        expect(clickhouseQuery).toContain(
            "col.default_kind IN ('MATERIALIZED', 'ALIAS', 'EPHEMERAL')"
        );
    });

    it('imports skip indexes in a shape the project file accepts', () => {
        const tables = createTablesFromMetadata({
            databaseMetadata: JSON.parse(sampleOutput) as DatabaseMetadata,
            databaseType: DatabaseType.CLICKHOUSE,
        });
        expect(tables[0].indexes).toHaveLength(1);
        expect(dbIndexSchema.safeParse(tables[0].indexes[0]).success).toBe(
            true
        );
        expect(tables[0].indexes[0].type).toBeUndefined();
    });

    it('keeps the full engine clause on tables but not on views', () => {
        const metadata = JSON.parse(sampleOutput) as DatabaseMetadata;
        const engineFull =
            'ReplacingMergeTree(ver) PARTITION BY toYYYYMM(ts) ORDER BY symbol SETTINGS index_granularity = 8192';
        metadata.tables[0].engine_full = engineFull;
        metadata.tables.push({
            ...metadata.tables[0],
            table: 'v_kline',
            type: 'VIEW',
            engine_full: 'View',
        });
        const tables = createTablesFromMetadata({
            databaseMetadata: metadata,
            databaseType: DatabaseType.CLICKHOUSE,
        });
        expect(tables.find((t) => t.name === 'kline_test')?.engine).toBe(
            engineFull
        );
        expect(tables.find((t) => t.name === 'v_kline')?.engine).toBe(
            undefined
        );
        expect(clickhouseQuery).toContain('toJSONString(tbl.engine_full)');
    });

    it('does not keep access keys from external engines', () => {
        const metadata = JSON.parse(sampleOutput) as DatabaseMetadata;
        metadata.tables[0].engine_full =
            "S3('https://x', 'LTAIxxxxxxxxxxxxxxxx', '[HIDDEN]', 'Parquet')";
        const [table] = createTablesFromMetadata({
            databaseMetadata: metadata,
            databaseType: DatabaseType.CLICKHOUSE,
        });
        expect(table.engine).toBe(
            "S3('https://x', '<AccessKeyId>', '<AccessKeySecret>', 'Parquet')"
        );
    });
});
