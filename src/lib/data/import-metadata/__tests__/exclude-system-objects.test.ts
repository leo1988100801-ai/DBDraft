import { describe, expect, it } from 'vitest';
import {
    excludeSystemObjects,
    loadDatabaseMetadata,
    type DatabaseMetadata,
} from '../metadata-types/database-metadata';

const table = (schema: string, name: string) => ({
    schema,
    table: name,
    rows: 0,
    type: 'BASE TABLE',
    comment: '',
});
const column = (schema: string, name: string) => ({
    schema,
    table: name,
    name: 'id',
    type: 'bigint',
    ordinal_position: 1,
    nullable: false,
});

const metadata = (extra: Partial<DatabaseMetadata> = {}): DatabaseMetadata => ({
    fk_info: [
        {
            schema: 'public',
            table: 'ord_order',
            column: 'job_id',
            foreign_key_name: 'fk_job',
            reference_schema: 'cron',
            reference_table: 'job',
            reference_column: 'jobid',
            fk_def: '',
        },
    ],
    pk_info: [
        { schema: 'public', table: 'ord_order', column: 'id', pk_def: '' },
        { schema: 'cron', table: 'job', column: 'jobid', pk_def: '' },
    ],
    columns: [
        column('public', 'ord_order'),
        column('cron', 'job'),
        column('cron', 'job_run_details'),
        column('polar_feature_utils', 'polar_unique_feature_usage'),
        column('public', 'pg_stat_statements'),
    ],
    indexes: [],
    tables: [
        table('public', 'ord_order'),
        table('cron', 'job'),
        table('cron', 'job_run_details'),
        table('polar_feature_utils', 'polar_unique_feature_usage'),
        table('public', 'spatial_ref_sys'),
    ],
    views: [
        {
            schema: 'public',
            view_name: 'pg_stat_statements',
            view_definition: '',
        },
        { schema: 'public', view_name: 'v_orders', view_definition: '' },
    ],
    database_name: 'shop',
    version: '',
    ...extra,
});

describe('excludeSystemObjects', () => {
    it('drops system schemas and extension-owned relations', () => {
        const result = excludeSystemObjects(
            metadata({
                system_tables: [
                    { schema: 'public', table: 'spatial_ref_sys' },
                    { schema: 'public', table: 'pg_stat_statements' },
                ],
            })
        );
        expect(result.tables.map((t) => `${t.schema}.${t.table}`)).toEqual([
            'public.ord_order',
        ]);
        expect(result.columns.map((c) => `${c.schema}.${c.table}`)).toEqual([
            'public.ord_order',
        ]);
        expect(result.pk_info).toHaveLength(1);
        expect(result.fk_info).toHaveLength(0);
        expect(result.views.map((v) => v.view_name)).toEqual(['v_orders']);
        expect(result.system_tables).toBeUndefined();
    });

    it('leaves metadata from other scripts untouched', () => {
        const input = metadata();
        expect(excludeSystemObjects(input)).toBe(input);
    });

    it('is applied by loadDatabaseMetadata', () => {
        const result = loadDatabaseMetadata(
            JSON.stringify(metadata({ system_tables: [] }))
        );
        expect(result.tables.map((t) => t.schema)).toEqual([
            'public',
            'public',
        ]);
    });
});
