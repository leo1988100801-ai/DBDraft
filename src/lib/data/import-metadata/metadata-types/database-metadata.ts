import { z } from 'zod';
import {
    CheckConstraintInfoSchema,
    type CheckConstraintInfo,
} from './check-constraint-info';
import { ForeignKeyInfoSchema, type ForeignKeyInfo } from './foreign-key-info';
import { PrimaryKeyInfoSchema, type PrimaryKeyInfo } from './primary-key-info';
import { ColumnInfoSchema, type ColumnInfo } from './column-info';
import { IndexInfoSchema, type IndexInfo } from './index-info';
import { TableInfoSchema, type TableInfo } from './table-info';
import { ViewInfoSchema, type ViewInfo } from './view-info';
import {
    DBCustomTypeInfoSchema,
    type DBCustomTypeInfo,
} from './custom-type-info';

export interface DatabaseMetadata {
    fk_info: ForeignKeyInfo[];
    pk_info: PrimaryKeyInfo[];
    columns: ColumnInfo[];
    indexes: IndexInfo[];
    tables: TableInfo[];
    views: ViewInfo[];
    check_constraints?: CheckConstraintInfo[];
    custom_types?: DBCustomTypeInfo[];
    /** Extension-owned relations (PostgreSQL), excluded on load */
    system_tables?: { schema: string; table: string }[];
    database_name: string;
    version: string;
}

// Schemas created by PostgreSQL itself or by extensions/cloud vendors
// (pg_cron, PolarDB), never part of the user's model.
const systemSchemaPattern =
    /^(pg_catalog|information_schema|pg_toast|pg_temp_\d+|pg_toast_temp_\d+|cron|polar_.*)$/i;

/**
 * Drops extension-owned tables and system schemas from PostgreSQL metadata.
 * Only applies to output of the PostgreSQL script (it reports `system_tables`),
 * so a MySQL database that happens to be named "cron" is left alone.
 */
export const excludeSystemObjects = (
    metadata: DatabaseMetadata
): DatabaseMetadata => {
    if (!Array.isArray(metadata.system_tables)) return metadata;

    const owned = new Set(
        metadata.system_tables.map((t) => `${t.schema}.${t.table}`)
    );
    const isSystem = (schema: string | undefined, table: string) =>
        (!!schema && systemSchemaPattern.test(schema)) ||
        owned.has(`${schema ?? ''}.${table}`);
    const keep = <T extends { schema: string; table: string }>(items: T[]) =>
        items.filter((item) => !isSystem(item.schema, item.table));

    return {
        ...metadata,
        tables: keep(metadata.tables),
        columns: keep(metadata.columns),
        indexes: keep(metadata.indexes),
        pk_info: keep(metadata.pk_info),
        fk_info: metadata.fk_info.filter(
            (fk) =>
                !isSystem(fk.schema, fk.table) &&
                !isSystem(fk.reference_schema ?? fk.schema, fk.reference_table)
        ),
        views: metadata.views.filter(
            (view) => !isSystem(view.schema, view.view_name)
        ),
        check_constraints: metadata.check_constraints
            ? keep(metadata.check_constraints)
            : undefined,
        custom_types: metadata.custom_types?.filter(
            (type) => !systemSchemaPattern.test(type.schema)
        ),
        system_tables: undefined,
    };
};

export const DatabaseMetadataSchema: z.ZodType<DatabaseMetadata> = z.object({
    fk_info: z.array(ForeignKeyInfoSchema),
    pk_info: z.array(PrimaryKeyInfoSchema),
    columns: z.array(ColumnInfoSchema),
    indexes: z.array(IndexInfoSchema),
    tables: z.array(TableInfoSchema),
    views: z.array(ViewInfoSchema),
    check_constraints: z.array(CheckConstraintInfoSchema).optional(),
    custom_types: z.array(DBCustomTypeInfoSchema).optional(),
    database_name: z.string(),
    version: z.string(),
});

export const isDatabaseMetadata = (obj: unknown): boolean => {
    const parsedObject = DatabaseMetadataSchema.safeParse(obj);

    if (!parsedObject.success) {
        console.error(parsedObject.error);
        return false;
    }

    return true;
};

export const loadDatabaseMetadata = (jsonString: string): DatabaseMetadata => {
    try {
        const parsedData: DatabaseMetadata = JSON.parse(jsonString);
        return excludeSystemObjects(parsedData);
    } catch (parseError) {
        throw new Error(`Error parsing JSON data: ${parseError}`);
    }
};
