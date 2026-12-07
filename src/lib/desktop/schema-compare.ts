import { DatabaseType } from '@/lib/domain/database-type';
import type { Diagram } from '@/lib/domain/diagram';
import type { DBTable } from '@/lib/domain/db-table';
import type { DBField } from '@/lib/domain/db-field';
import type { DBIndex } from '@/lib/domain/db-index';
import type { DBRelationship } from '@/lib/domain/db-relationship';
import { defaultSchemas } from '@/lib/data/default-schemas';
import { exportBaseSQL } from '@/lib/data/sql-export/export-sql-script';
import { APP_NAME } from '@/lib/brand';

type Dialect = 'pg' | 'mysql' | 'ch';

export type FieldChangeKind =
    | 'type'
    | 'nullable'
    | 'default'
    | 'comments'
    | 'primaryKey'
    | 'unique';

export interface FieldPair {
    design: DBField;
    db: DBField;
    changes: FieldChangeKind[];
}

export interface TablePair {
    design: DBTable;
    db: DBTable;
    fieldPairs: FieldPair[];
    /** In the diagram but not in the database */
    designOnlyFields: DBField[];
    /** In the database but not in the diagram */
    dbOnlyFields: DBField[];
    commentChanged: boolean;
}

export interface SchemaComparison {
    databaseType: DatabaseType;
    /** Table and column names matched case-insensitively */
    ignoreCase?: boolean;
    ignoreIndexes?: boolean;
    design: Diagram;
    db: Diagram;
    tablePairs: TablePair[];
    designOnlyTables: DBTable[];
    dbOnlyTables: DBTable[];
}

export interface ComparisonSummary {
    designOnlyTables: number;
    dbOnlyTables: number;
    designOnlyFields: number;
    dbOnlyFields: number;
    changedFields: number;
    changedTables: number;
}

const dialectOf = (databaseType: DatabaseType): Dialect => {
    switch (databaseType) {
        case DatabaseType.MYSQL:
        case DatabaseType.MARIADB:
            return 'mysql';
        case DatabaseType.CLICKHOUSE:
            return 'ch';
        default:
            return 'pg';
    }
};

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

const typeAliases: Record<Dialect, Record<string, string>> = {
    pg: {
        'character varying': 'varchar',
        character: 'char',
        bpchar: 'char',
        bool: 'boolean',
        integer: 'int',
        int4: 'int',
        int2: 'smallint',
        int8: 'bigint',
        float4: 'real',
        float8: 'double precision',
        'timestamp with time zone': 'timestamptz',
        'timestamp without time zone': 'timestamp',
        datetime: 'timestamp',
        'time with time zone': 'timetz',
        'time without time zone': 'time',
        'bit varying': 'varbit',
        decimal: 'numeric',
    },
    mysql: {
        integer: 'int',
        numeric: 'decimal',
        bool: 'tinyint',
        boolean: 'tinyint',
        'double precision': 'double',
        real: 'double',
    },
    ch: {},
};

const lengthTypes = new Set([
    'varchar',
    'char',
    'nvarchar',
    'nchar',
    'binary',
    'varbinary',
    'bit',
    'varbit',
]);
const precisionTypes = new Set(['numeric', 'decimal']);

const baseTypeName = (field: DBField, dialect: Dialect): string => {
    const raw = field.type.name.trim().toLowerCase().replace(/\s+/g, ' ');
    const name = raw.replace(/\[\]$/, '');
    if (dialect === 'ch') return name.replace(/\s*,\s*/g, ', ');
    return typeAliases[dialect][name] ?? name;
};

const isArrayField = (field: DBField) =>
    !!field.isArray || field.type.name.trim().endsWith('[]');

/** Comparable type signature, e.g. `varchar(64)`, `numeric(20,10)`, `int[]` */
export const typeSignature = (field: DBField, dialect: Dialect): string => {
    const base = baseTypeName(field, dialect);
    if (dialect === 'ch') return base;
    let sig = base;
    if (lengthTypes.has(base) && field.characterMaximumLength) {
        sig += `(${String(field.characterMaximumLength).toLowerCase()})`;
    } else if (precisionTypes.has(base) && field.precision) {
        sig += field.scale
            ? `(${field.precision},${field.scale})`
            : `(${field.precision})`;
    }
    return isArrayField(field) ? `${sig}[]` : sig;
};

const stripOuterParens = (value: string): string => {
    let s = value;
    while (s.startsWith('(') && s.endsWith(')')) {
        let depth = 0;
        let closesAtEnd = true;
        for (let i = 0; i < s.length; i++) {
            if (s[i] === '(') depth++;
            else if (s[i] === ')') depth--;
            if (depth === 0 && i < s.length - 1) {
                closesAtEnd = false;
                break;
            }
        }
        if (!closesAtEnd) break;
        s = s.slice(1, -1).trim();
    }
    return s;
};

export const normalizeDefault = (value?: string | null): string => {
    if (value === undefined || value === null) return '';
    let s = value.trim();
    s = s.replace(/::\s*[a-z_][a-z0-9_ ."]*(\([\d\s,]*\))?(\[\])?/gi, '');
    s = stripOuterParens(s.trim());
    if (/^'[\s\S]*'$/.test(s)) s = s.slice(1, -1).replace(/''/g, "'");
    s = s.toLowerCase();
    if (s === 'now()' || s === 'current_timestamp()') s = 'current_timestamp';
    if (s === 'null') s = '';
    return s;
};

const normalizeComment = (value?: string | null) => (value ?? '').trim();

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

const nameKey = (name: string, dialect: Dialect) =>
    dialect === 'mysql' ? name.toLowerCase() : name;

const schemaOf = (table: DBTable, databaseType: DatabaseType) =>
    table.schema || defaultSchemas[databaseType] || '';

const matchKey = (dialect: Dialect, ignoreCase?: boolean) =>
    ignoreCase
        ? (name: string) => name.toLowerCase()
        : (name: string) => nameKey(name, dialect);

const matchTables = (
    designTables: DBTable[],
    dbTables: DBTable[],
    databaseType: DatabaseType,
    key: (name: string) => string
) => {
    const dialect = dialectOf(databaseType);
    const pairs: Array<{ design: DBTable; db: DBTable }> = [];
    const usedDb = new Set<string>();
    const unmatchedDesign: DBTable[] = [];

    const tryMatch = (
        design: DBTable,
        predicate: (db: DBTable) => boolean
    ): boolean => {
        const candidates = dbTables.filter(
            (db) => !usedDb.has(db.id) && predicate(db)
        );
        if (candidates.length !== 1) return false;
        usedDb.add(candidates[0].id);
        pairs.push({ design, db: candidates[0] });
        return true;
    };

    // Pass 1: schema + name. MySQL ignores schema (it is the connected database).
    designTables.forEach((design) => {
        const matched = tryMatch(
            design,
            (db) =>
                key(db.name) === key(design.name) &&
                (dialect === 'mysql' ||
                    schemaOf(db, databaseType) ===
                        schemaOf(design, databaseType))
        );
        if (!matched) unmatchedDesign.push(design);
    });

    // Pass 2: name only, when it is unambiguous.
    const designOnlyTables = unmatchedDesign.filter(
        (design) => !tryMatch(design, (db) => key(db.name) === key(design.name))
    );

    return {
        pairs,
        designOnlyTables,
        dbOnlyTables: dbTables.filter((db) => !usedDb.has(db.id)),
    };
};

/** Unique flag or a single-column unique index; not meaningful on primary keys. */
const isEffectivelyUnique = (table: DBTable, field: DBField) =>
    !field.primaryKey &&
    (!!field.unique ||
        table.indexes.some(
            (index) =>
                index.unique &&
                !index.isPrimaryKey &&
                index.fieldIds.length === 1 &&
                index.fieldIds[0] === field.id
        ));

const compareFields = (
    designTable: DBTable,
    design: DBField,
    dbTable: DBTable,
    db: DBField,
    dialect: Dialect
): FieldChangeKind[] => {
    const changes: FieldChangeKind[] = [];
    if (typeSignature(design, dialect) !== typeSignature(db, dialect)) {
        changes.push('type');
    }
    if (dialect !== 'ch' && !design.primaryKey && !db.primaryKey) {
        if (!!design.nullable !== !!db.nullable) changes.push('nullable');
    }
    if (normalizeDefault(design.default) !== normalizeDefault(db.default)) {
        changes.push('default');
    }
    if (normalizeComment(design.comments) !== normalizeComment(db.comments)) {
        changes.push('comments');
    }
    if (!!design.primaryKey !== !!db.primaryKey) changes.push('primaryKey');
    if (
        !design.primaryKey &&
        !db.primaryKey &&
        isEffectivelyUnique(designTable, design) !==
            isEffectivelyUnique(dbTable, db)
    ) {
        changes.push('unique');
    }
    return changes;
};

export interface CompareOptions {
    ignoreCase?: boolean;
    ignoreComments?: boolean;
    ignoreDefaults?: boolean;
    ignoreIndexes?: boolean;
}

export const compareSchemas = ({
    design,
    db,
    ignoreCase,
    ignoreComments,
    ignoreDefaults,
    ignoreIndexes,
}: {
    design: Diagram;
    db: Diagram;
} & CompareOptions): SchemaComparison => {
    const ignoredKinds = new Set<FieldChangeKind>([
        ...(ignoreComments ? (['comments'] as const) : []),
        ...(ignoreDefaults ? (['default'] as const) : []),
    ]);
    const databaseType = design.databaseType;
    const dialect = dialectOf(databaseType);
    const key = matchKey(dialect, ignoreCase);
    const { pairs, designOnlyTables, dbOnlyTables } = matchTables(
        design.tables ?? [],
        db.tables ?? [],
        databaseType,
        key
    );

    const tablePairs: TablePair[] = pairs.map(({ design: dt, db: bt }) => {
        const usedDb = new Set<string>();
        const fieldPairs: FieldPair[] = [];
        const designOnlyFields: DBField[] = [];
        dt.fields.forEach((df) => {
            const bf = bt.fields.find(
                (f) => !usedDb.has(f.id) && key(f.name) === key(df.name)
            );
            if (!bf) {
                designOnlyFields.push(df);
                return;
            }
            usedDb.add(bf.id);
            fieldPairs.push({
                design: df,
                db: bf,
                changes: compareFields(dt, df, bt, bf, dialect).filter(
                    (kind) => !ignoredKinds.has(kind)
                ),
            });
        });
        return {
            design: dt,
            db: bt,
            fieldPairs,
            designOnlyFields,
            dbOnlyFields: bt.fields.filter((f) => !usedDb.has(f.id)),
            commentChanged:
                !ignoreComments &&
                normalizeComment(dt.comments) !== normalizeComment(bt.comments),
        };
    });

    return {
        databaseType,
        ignoreCase,
        ignoreIndexes,
        design,
        db,
        tablePairs,
        designOnlyTables,
        dbOnlyTables,
    };
};

export const summarizeComparison = (
    comparison: SchemaComparison
): ComparisonSummary => {
    const summary: ComparisonSummary = {
        designOnlyTables: comparison.designOnlyTables.length,
        dbOnlyTables: comparison.dbOnlyTables.length,
        designOnlyFields: 0,
        dbOnlyFields: 0,
        changedFields: 0,
        changedTables: 0,
    };
    comparison.tablePairs.forEach((pair) => {
        const changed = pair.fieldPairs.filter((p) => p.changes.length > 0);
        summary.designOnlyFields += pair.designOnlyFields.length;
        summary.dbOnlyFields += pair.dbOnlyFields.length;
        summary.changedFields += changed.length;
        if (
            changed.length ||
            pair.designOnlyFields.length ||
            pair.dbOnlyFields.length ||
            pair.commentChanged
        ) {
            summary.changedTables++;
        }
    });
    return summary;
};

// ---------------------------------------------------------------------------
// Aligned diagram for canvas highlighting
// ---------------------------------------------------------------------------

/**
 * Builds a copy of the database diagram that reuses the canvas IDs and visual
 * attributes for matched objects, so the diff engine (which matches by ID)
 * only reports real structural differences.
 */
export const buildAlignedDiagram = (comparison: SchemaComparison): Diagram => {
    const { design, db, tablePairs, dbOnlyTables, databaseType } = comparison;
    const dialect = dialectOf(databaseType);
    const tableIdMap = new Map<string, string>();
    const fieldIdMap = new Map<string, string>();

    const alignedPairs: DBTable[] = tablePairs.map((pair) => {
        tableIdMap.set(pair.db.id, pair.design.id);
        const fields: DBField[] = pair.fieldPairs.map(
            ({ design: df, db: bf, changes }) => {
                fieldIdMap.set(bf.id, df.id);
                const field: DBField = { ...df, name: bf.name };
                if (changes.includes('type')) {
                    field.type = bf.type;
                    field.characterMaximumLength = bf.characterMaximumLength;
                    field.precision = bf.precision;
                    field.scale = bf.scale;
                    field.isArray = bf.isArray;
                }
                if (changes.includes('nullable')) field.nullable = bf.nullable;
                if (changes.includes('default')) field.default = bf.default;
                if (changes.includes('comments')) field.comments = bf.comments;
                if (changes.includes('primaryKey'))
                    field.primaryKey = bf.primaryKey;
                if (changes.includes('unique')) {
                    field.unique = isEffectivelyUnique(pair.db, bf);
                }
                return field;
            }
        );

        const indexes: DBIndex[] = pair.design.indexes.filter(
            (index) => index.isPrimaryKey
        );
        pair.db.indexes
            .filter((index) => !index.isPrimaryKey)
            .forEach((index) => {
                const fieldIds = index.fieldIds.map(
                    (id) => fieldIdMap.get(id) ?? id
                );
                const match = pair.design.indexes.find(
                    (di) =>
                        !di.isPrimaryKey &&
                        nameKey(di.name, dialect) ===
                            nameKey(index.name, dialect)
                );
                const sameShape =
                    match &&
                    match.unique === index.unique &&
                    match.fieldIds.join(',') === fieldIds.join(',');
                indexes.push(
                    sameShape
                        ? match
                        : { ...index, id: match?.id ?? index.id, fieldIds }
                );
            });

        return {
            ...pair.design,
            name: pair.db.name,
            comments: pair.commentChanged
                ? pair.db.comments
                : pair.design.comments,
            fields: [...fields, ...pair.dbOnlyFields],
            indexes,
        };
    });

    const designTables = design.tables ?? [];
    let offsetX = 0;
    if (designTables.length > 0 && dbOnlyTables.length > 0) {
        const rightmost = Math.max(
            ...designTables.map((t) => t.x + (t.width ?? 250))
        );
        const leftmost = Math.min(...dbOnlyTables.map((t) => t.x));
        offsetX = rightmost + 150 - leftmost;
    }
    const extraTables = dbOnlyTables.map((t) => ({ ...t, x: t.x + offsetX }));

    const fkKeyOf = (
        rel: DBRelationship,
        tables: DBTable[],
        mapTableId: (id: string) => string
    ) => {
        const fk = resolveForeignKey(rel, tables);
        if (!fk) return null;
        return [
            mapTableId(fk.fkTable.id),
            nameKey(fk.fkField.name, dialect),
            mapTableId(fk.refTable.id),
            nameKey(fk.refField.name, dialect),
        ].join('|');
    };

    const designRelByKey = new Map<string, DBRelationship>();
    (design.relationships ?? []).forEach((rel) => {
        const key = fkKeyOf(rel, designTables, (id) => id);
        if (key) designRelByKey.set(key, rel);
    });

    const relationships: DBRelationship[] = (db.relationships ?? []).map(
        (rel) => {
            const key = fkKeyOf(
                rel,
                db.tables ?? [],
                (id) => tableIdMap.get(id) ?? id
            );
            const match = key ? designRelByKey.get(key) : undefined;
            if (match) return match;
            return {
                ...rel,
                sourceTableId:
                    tableIdMap.get(rel.sourceTableId) ?? rel.sourceTableId,
                targetTableId:
                    tableIdMap.get(rel.targetTableId) ?? rel.targetTableId,
                sourceFieldId:
                    fieldIdMap.get(rel.sourceFieldId) ?? rel.sourceFieldId,
                targetFieldId:
                    fieldIdMap.get(rel.targetFieldId) ?? rel.targetFieldId,
            };
        }
    );

    return {
        ...design,
        tables: [...alignedPairs, ...extraTables],
        relationships,
    };
};

// ---------------------------------------------------------------------------
// Migration SQL (database -> diagram)
// ---------------------------------------------------------------------------

const resolveForeignKey = (rel: DBRelationship, tables: DBTable[]) => {
    const sourceTable = tables.find((t) => t.id === rel.sourceTableId);
    const targetTable = tables.find((t) => t.id === rel.targetTableId);
    const sourceField = sourceTable?.fields.find(
        (f) => f.id === rel.sourceFieldId
    );
    const targetField = targetTable?.fields.find(
        (f) => f.id === rel.targetFieldId
    );
    if (!sourceTable || !targetTable || !sourceField || !targetField) {
        return null;
    }
    if (rel.sourceCardinality === 'many' && rel.targetCardinality === 'many') {
        return null;
    }
    // Same rule as the SQL exporter: the FK lives on the "many" side.
    return rel.sourceCardinality === 'many' && rel.targetCardinality === 'one'
        ? {
              fkTable: sourceTable,
              fkField: sourceField,
              refTable: targetTable,
              refField: targetField,
          }
        : {
              fkTable: targetTable,
              fkField: targetField,
              refTable: sourceTable,
              refField: sourceField,
          };
};

const quoteIdent = (name: string, dialect: Dialect) =>
    dialect === 'pg'
        ? `"${name.replace(/"/g, '""')}"`
        : `\`${name.replace(/`/g, '``')}\``;

const quoteString = (value: string, dialect: Dialect) => {
    const escaped = value.replace(/'/g, "''");
    return `'${dialect === 'pg' ? escaped : escaped.replace(/\\/g, '\\\\')}'`;
};

const tableRef = (table: DBTable, dialect: Dialect) =>
    dialect !== 'mysql' && table.schema
        ? `${quoteIdent(table.schema, dialect)}.${quoteIdent(table.name, dialect)}`
        : quoteIdent(table.name, dialect);

const formatDefault = (raw: string, dialect: Dialect): string => {
    const v = raw.trim();
    if (/^'[\s\S]*'$/.test(v)) return v;
    if (/^-?\d+(\.\d+)?$/.test(v)) return v;
    if (
        /^(true|false|null|current_timestamp|current_date|current_time|localtimestamp|localtime)$/i.test(
            v
        )
    ) {
        return v;
    }
    if (v.includes('(') || v.includes('::')) return v;
    return quoteString(v, dialect);
};

const clickhouseTypeNames = [
    'Nullable',
    'LowCardinality',
    'String',
    'FixedString',
    'UInt8',
    'UInt16',
    'UInt32',
    'UInt64',
    'UInt128',
    'UInt256',
    'Int8',
    'Int16',
    'Int32',
    'Int64',
    'Int128',
    'Int256',
    'Float32',
    'Float64',
    'BFloat16',
    'Decimal',
    'Decimal32',
    'Decimal64',
    'Decimal128',
    'Decimal256',
    'Bool',
    'Date',
    'Date32',
    'DateTime',
    'DateTime64',
    'UUID',
    'IPv4',
    'IPv6',
    'Enum8',
    'Enum16',
    'Array',
    'Map',
    'Tuple',
    'Nested',
    'JSON',
    'Object',
    'Variant',
    'Dynamic',
    'Nothing',
    'Point',
    'Ring',
    'Polygon',
    'MultiPolygon',
    'AggregateFunction',
    'SimpleAggregateFunction',
];
const clickhouseTypeCase = new Map(
    clickhouseTypeNames.map((name) => [name.toLowerCase(), name])
);

/** `asia/shanghai` -> `Asia/Shanghai`, `utc` -> `UTC`; only applied to all-lowercase names. */
const restoreTimeZoneCase = (zone: string): string => {
    if (zone !== zone.toLowerCase()) return zone;
    return zone
        .split('/')
        .map((segment) =>
            /^(utc|gmt|uct|est|mst|hst|cet|eet|met|wet)([+-]\d+)?$/.test(
                segment
            )
                ? segment.toUpperCase()
                : segment.replace(
                      /(^|[_-])([a-z])/g,
                      (_, sep: string, ch: string) => sep + ch.toUpperCase()
                  )
        )
        .join('/');
};

/**
 * Diagrams imported by older builds have lower-cased ClickHouse types, but
 * ClickHouse type names and time zones are case-sensitive.
 */
const restoreClickHouseType = (type: string): string =>
    type
        .split(/('(?:[^'\\]|\\.)*')/)
        .map((part, i, parts) => {
            if (i % 2 === 0) {
                return part.replace(
                    /[A-Za-z_][A-Za-z0-9_]*/g,
                    (word) => clickhouseTypeCase.get(word.toLowerCase()) ?? word
                );
            }
            const isTimeZone = /datetime(64)?\s*\([^()]*$/i.test(
                parts.slice(0, i).join('')
            );
            return isTimeZone
                ? `'${restoreTimeZoneCase(part.slice(1, -1))}'`
                : part;
        })
        .join('');

const renderType = (field: DBField, dialect: Dialect): string | null => {
    const name = field.type.name.trim();
    const lower = name.toLowerCase();
    if (dialect === 'ch') return restoreClickHouseType(name);
    if (lower === 'user-defined' || lower === 'array') return null;
    if (dialect === 'mysql' && (lower === 'enum' || lower === 'set')) {
        return null;
    }
    const base = baseTypeName(field, dialect);
    let type = name.replace(/\[\]$/, '');
    if (!type.includes('(')) {
        if (lengthTypes.has(base) && field.characterMaximumLength) {
            type += `(${field.characterMaximumLength})`;
        } else if (precisionTypes.has(base) && field.precision) {
            type += field.scale
                ? `(${field.precision}, ${field.scale})`
                : `(${field.precision})`;
        }
    }
    if (dialect === 'pg' && isArrayField(field)) type += '[]';
    return type;
};

/** ClickHouse column kinds other than DEFAULT are imported as `MATERIALIZED <expr>` etc. */
const COLUMN_KIND = /^(MATERIALIZED|ALIAS|EPHEMERAL)\b/i;

const columnKind = (field: DBField) =>
    field.default
        ? (COLUMN_KIND.exec(field.default.trim())?.[1].toUpperCase() ??
          'DEFAULT')
        : undefined;

const defaultClause = (value: string, dialect: Dialect, raw = false) =>
    dialect === 'ch' && COLUMN_KIND.test(value.trim())
        ? value.trim()
        : `DEFAULT ${raw ? value : formatDefault(value, dialect)}`;

const describeField = (field: DBField, dialect: Dialect): string => {
    const parts = [renderType(field, dialect) ?? field.type.name];
    if (dialect !== 'ch') parts.push(field.nullable ? 'NULL' : 'NOT NULL');
    if (field.default) parts.push(defaultClause(field.default, dialect, true));
    if (field.comments)
        parts.push(`COMMENT ${quoteString(field.comments, dialect)}`);
    return parts.join(' ');
};

const columnDefinition = (
    field: DBField,
    dialect: Dialect,
    { forAdd }: { forAdd: boolean }
): string | null => {
    const type = renderType(field, dialect);
    if (!type) return null;
    const parts = [quoteIdent(field.name, dialect), type];
    if (dialect === 'pg') {
        if (!field.nullable) parts.push('NOT NULL');
        if (forAdd && field.increment && !field.default) {
            parts.push('GENERATED BY DEFAULT AS IDENTITY');
        } else if (field.default) {
            parts.push(`DEFAULT ${formatDefault(field.default, dialect)}`);
        }
    } else if (dialect === 'mysql') {
        parts.push(field.nullable ? 'NULL' : 'NOT NULL');
        if (field.increment) parts.push('AUTO_INCREMENT');
        else if (field.default) {
            parts.push(`DEFAULT ${formatDefault(field.default, dialect)}`);
        }
        if (field.comments) {
            parts.push(`COMMENT ${quoteString(field.comments, dialect)}`);
        }
    } else {
        if (field.default) parts.push(defaultClause(field.default, dialect));
        if (field.comments) {
            parts.push(`COMMENT ${quoteString(field.comments, dialect)}`);
        }
    }
    return parts.join(' ');
};

interface IndexShape {
    name: string;
    unique: boolean;
    columns: string[];
    type?: string;
}

const tableIndexShapes = (table: DBTable, dialect: Dialect): IndexShape[] => {
    const pkColumns = table.fields
        .filter((f) => f.primaryKey)
        .map((f) => nameKey(f.name, dialect));
    const shapes: IndexShape[] = [];
    table.indexes.forEach((index) => {
        const columns = index.fieldIds
            .map((id) => table.fields.find((f) => f.id === id)?.name)
            .filter((name): name is string => !!name);
        if (columns.length === 0) return;
        const isPk =
            index.isPrimaryKey ||
            /^primary$/i.test(index.name) ||
            (/_pkey$/i.test(index.name) &&
                columns.map((c) => nameKey(c, dialect)).join(',') ===
                    pkColumns.join(','));
        if (isPk) return;
        shapes.push({
            name: index.name,
            unique: index.unique,
            columns,
            type: index.type ?? undefined,
        });
    });
    // Fields flagged unique without a matching single-column unique index.
    table.fields
        .filter((f) => f.unique && !f.primaryKey)
        .forEach((f) => {
            const covered = shapes.some(
                (s) =>
                    s.unique &&
                    s.columns.length === 1 &&
                    nameKey(s.columns[0], dialect) === nameKey(f.name, dialect)
            );
            if (!covered) {
                shapes.push({
                    name: `${table.name}_${f.name}_key`,
                    unique: true,
                    columns: [f.name],
                });
            }
        });
    return shapes;
};

const shapeSignature = (shape: IndexShape, dialect: Dialect) =>
    `${shape.unique ? 'u' : 'i'}:${shape.columns
        .map((c) => nameKey(c, dialect))
        .join(',')}`;

const createIndexSQL = (
    table: DBTable,
    shape: IndexShape,
    dialect: Dialect
): string => {
    const columns = shape.columns.map((c) => quoteIdent(c, dialect)).join(', ');
    const using =
        dialect === 'pg' && shape.type && shape.type.toLowerCase() !== 'btree'
            ? ` USING ${shape.type.toUpperCase()}`
            : '';
    return `CREATE ${shape.unique ? 'UNIQUE ' : ''}INDEX ${quoteIdent(shape.name, dialect)} ON ${tableRef(table, dialect)}${using} (${columns});`;
};

const dropIndexSQL = (table: DBTable, name: string, dialect: Dialect) =>
    dialect === 'pg'
        ? `DROP INDEX ${table.schema ? `${quoteIdent(table.schema, dialect)}.` : ''}${quoteIdent(name, dialect)};`
        : `DROP INDEX ${quoteIdent(name, dialect)} ON ${tableRef(table, dialect)};`;

// ---------------------------------------------------------------------------
// Database -> diagram, per table
// ---------------------------------------------------------------------------

export interface SyncCandidate {
    key: string;
    label: string;
    kind: 'changed' | 'dbOnly' | 'designOnly';
    detail: string;
}

const indexesDiffer = (pair: TablePair, dialect: Dialect) => {
    const signatures = (table: DBTable) =>
        tableIndexShapes(table, dialect)
            .map((s) => shapeSignature(s, dialect))
            .sort()
            .join(';');
    return signatures(pair.design) !== signatures(pair.db);
};

export const listSyncCandidates = (
    comparison: SchemaComparison
): SyncCandidate[] => {
    const dialect = dialectOf(comparison.databaseType);
    const candidates: SyncCandidate[] = [];
    comparison.tablePairs.forEach((pair) => {
        const changed = pair.fieldPairs.filter((p) => p.changes.length).length;
        const parts: string[] = [];
        if (pair.dbOnlyFields.length) {
            parts.push(`数据库多 ${pair.dbOnlyFields.length} 个字段`);
        }
        if (pair.designOnlyFields.length) {
            parts.push(`图表多 ${pair.designOnlyFields.length} 个字段`);
        }
        if (changed) parts.push(`${changed} 个字段定义不同`);
        if (pair.commentChanged) parts.push('表注释不同');
        if (indexesDiffer(pair, dialect)) parts.push('索引不同');
        if (parts.length) {
            candidates.push({
                key: `pair:${pair.design.id}`,
                label: tableLabel(pair.db),
                kind: 'changed',
                detail: parts.join('，'),
            });
        }
    });
    comparison.dbOnlyTables.forEach((table) =>
        candidates.push({
            key: `db:${table.id}`,
            label: tableLabel(table),
            kind: 'dbOnly',
            detail: '只在数据库中，加入图表',
        })
    );
    comparison.designOnlyTables.forEach((table) =>
        candidates.push({
            key: `design:${table.id}`,
            label: tableLabel(table),
            kind: 'designOnly',
            detail: '数据库中没有，从图表删除',
        })
    );
    return candidates;
};

/**
 * Replaces the selected diagram tables with their database version, adds
 * selected database-only tables and removes selected diagram-only tables.
 * Positions, colors and groups of existing tables are kept.
 */
export const applyDatabaseToDiagram = (
    comparison: SchemaComparison,
    aligned: Diagram,
    selectedKeys: Set<string>
): Diagram => {
    const { design } = comparison;
    const alignedById = new Map((aligned.tables ?? []).map((t) => [t.id, t]));
    const touched = new Set<string>();

    const tables: DBTable[] = [];
    (design.tables ?? []).forEach((table) => {
        if (selectedKeys.has(`design:${table.id}`)) return;
        if (selectedKeys.has(`pair:${table.id}`)) {
            const replacement = alignedById.get(table.id);
            if (replacement) {
                tables.push(replacement);
                touched.add(table.id);
                return;
            }
        }
        tables.push(table);
    });
    comparison.dbOnlyTables.forEach((table) => {
        const added = alignedById.get(table.id);
        if (added && selectedKeys.has(`db:${table.id}`)) {
            tables.push(added);
            touched.add(table.id);
        }
    });

    const fieldExists = (tableId: string, fieldId: string) =>
        tables
            .find((t) => t.id === tableId)
            ?.fields.some((f) => f.id === fieldId) ?? false;
    const relationshipValid = (rel: DBRelationship) =>
        fieldExists(rel.sourceTableId, rel.sourceFieldId) &&
        fieldExists(rel.targetTableId, rel.targetFieldId);

    const relationships = (design.relationships ?? []).filter(
        relationshipValid
    );
    const relationshipIds = new Set(relationships.map((r) => r.id));
    (aligned.relationships ?? []).forEach((rel) => {
        if (relationshipIds.has(rel.id)) return;
        if (
            !touched.has(rel.sourceTableId) &&
            !touched.has(rel.targetTableId)
        ) {
            return;
        }
        if (relationshipValid(rel)) relationships.push(rel);
    });

    const tableIds = new Set(tables.map((t) => t.id));
    return {
        ...design,
        tables,
        relationships,
        dependencies: (design.dependencies ?? []).filter(
            (d) => tableIds.has(d.tableId) && tableIds.has(d.dependentTableId)
        ),
        updatedAt: new Date(),
    };
};

export type MigrationSection = 'create' | 'alter' | 'fk' | 'drop';

export interface MigrationStatement {
    section: MigrationSection;
    /** Same key as the table row: `pair:<id>`, `design:<id>` or `db:<id>` */
    key: string;
    /** Display name of the table the statement belongs to */
    table: string;
    /** Explanation shown above the statement */
    note?: string;
    /** Empty when the item is only a note */
    sql: string;
    /** DROP statements and statements that need manual work are never executed */
    executable: boolean;
    /** Locally detected risks: data loss, failures, long locks */
    risks?: MigrationRisk[];
}

export interface MigrationRisk {
    level: 'high' | 'medium';
    text: string;
}

export const riskLevelText: Record<MigrationRisk['level'], string> = {
    high: '高风险',
    medium: '注意',
};

const INT_RANK: Record<string, number> = {
    tinyint: 1,
    int8: 1,
    smallint: 2,
    int2: 2,
    int16: 2,
    mediumint: 3,
    int: 4,
    integer: 4,
    int4: 4,
    int32: 4,
    bigint: 5,
    int64: 5,
};
const TEXT_RANK: Record<string, number> = {
    tinytext: 1,
    text: 2,
    mediumtext: 3,
    longtext: 4,
};

const typeFamily = (name: string) => {
    const lower = name
        .toLowerCase()
        .replace(/^nullable\((.*)\)$/, '$1')
        .replace(/ unsigned$/, '');
    if (INT_RANK[lower] || /^u?int\d+$/.test(lower)) return 'int';
    if (/^(decimal|numeric|float|double|real|money)/.test(lower))
        return 'number';
    if (/(char|text|string|clob)/.test(lower)) return 'string';
    if (/^(date|time|year)/.test(lower)) return 'time';
    if (/(bool|bit)/.test(lower)) return 'bool';
    if (/(json)/.test(lower)) return 'json';
    if (/(blob|binary|bytea)/.test(lower)) return 'binary';
    return undefined;
};

const UINT_RANK: Record<string, number> = {
    uint8: 1,
    uint16: 2,
    uint32: 4,
    uint64: 5,
};

const intRank = (name: string, dialect: Dialect, crdb: boolean) => {
    if (dialect === 'ch') return INT_RANK[name] ?? UINT_RANK[name];
    // PostgreSQL's INT8 is BIGINT; CockroachDB's INT / INTEGER are 64-bit.
    if (dialect === 'pg' && name === 'int8') return INT_RANK.bigint;
    if (crdb && (name === 'int' || name === 'integer')) return INT_RANK.bigint;
    return INT_RANK[name];
};

const lengthOf = (field: DBField) => {
    const value = Number(field.characterMaximumLength);
    return Number.isFinite(value) && value > 0 ? value : undefined;
};

const indexRisks = (
    shape: { unique: boolean },
    dialect: Dialect,
    rebuild: boolean,
    crdb: boolean
): MigrationRisk[] => [
    ...(rebuild
        ? [
              {
                  level: 'medium' as const,
                  text: '先删后建：重建完成前，依赖这个索引的查询会变慢',
              },
          ]
        : []),
    ...(shape.unique
        ? [
              {
                  level: 'medium' as const,
                  text: '唯一索引：已有重复数据时会执行失败',
              },
          ]
        : []),
    {
        level: 'medium',
        text: crdb
            ? 'CockroachDB 在线建索引，不阻塞读写，但大表回填耗时较长，期间会占用较多 IO'
            : dialect === 'pg'
              ? '大表建索引耗时较长且会阻塞写入，可改用 CREATE INDEX CONCURRENTLY（不能放在事务里）'
              : '大表建索引耗时较长，执行期间会占用较多 IO',
    },
];

const unwrapClickHouse = (name: string): string => {
    const inner = /^(?:nullable|lowcardinality)\((.*)\)$/i.exec(name.trim());
    return inner ? unwrapClickHouse(inner[1]) : name.trim();
};

const DECIMAL_WIDTH: Record<string, number> = {
    '32': 9,
    '64': 18,
    '128': 38,
    '256': 76,
};

/** Precision and scale of `Decimal(P, S)` / `Decimal64(S)`. */
const clickhouseDecimal = (type: string) => {
    const sized = /^decimal(32|64|128|256)\((\d+)\)$/i.exec(type);
    if (sized) {
        return {
            precision: DECIMAL_WIDTH[sized[1]],
            scale: Number(sized[2]),
        };
    }
    const plain = /^decimal\((\d+)(?:,\s*(\d+))?\)$/i.exec(type);
    return plain
        ? { precision: Number(plain[1]), scale: Number(plain[2] ?? 0) }
        : undefined;
};

/** ClickHouse keeps precision, scale and nullability in the type name. */
const clickhouseNarrowing = (fromType: string, toType: string): string[] => {
    const out: string[] = [];
    if (/nullable\(/i.test(fromType) && !/nullable\(/i.test(toType)) {
        out.push('去掉 Nullable：已有 NULL 值时执行会失败');
    }
    const from = unwrapClickHouse(fromType);
    const to = unwrapClickHouse(toType);
    const fromDecimal = clickhouseDecimal(from);
    const toDecimal = clickhouseDecimal(to);
    if (fromDecimal && toDecimal) {
        if (
            toDecimal.precision - toDecimal.scale <
            fromDecimal.precision - fromDecimal.scale
        ) {
            out.push(
                `整数位从 ${fromDecimal.precision - fromDecimal.scale} 位减到 ${toDecimal.precision - toDecimal.scale} 位（${from} → ${to}），超出范围的值会执行失败`
            );
        }
        if (toDecimal.scale < fromDecimal.scale) {
            out.push(
                `小数位从 ${fromDecimal.scale} 减到 ${toDecimal.scale}，已有数据会被截断`
            );
        }
    }
    const fromTime = /^datetime64\((\d+)/i.exec(from);
    const toTime = /^datetime64\((\d+)/i.exec(to);
    if (fromTime && toTime && Number(toTime[1]) < Number(fromTime[1])) {
        out.push(
            `时间精度从 ${fromTime[1]} 位降到 ${toTime[1]} 位小数秒，已有数据的精度会丢失`
        );
    } else if (fromTime && /^datetime(\(|$)/i.test(to)) {
        out.push('DateTime64 改为 DateTime：已有数据的小数秒会丢失');
    }
    const fromInt = /^(u?)int\d+$/i.exec(from);
    const toInt = /^(u?)int\d+$/i.exec(to);
    if (
        fromInt &&
        toInt &&
        fromInt[1].toLowerCase() !== toInt[1].toLowerCase()
    ) {
        out.push(
            `有符号和无符号互转（${from} → ${to}），负数或超出范围的值会被改写`
        );
    }
    return out;
};

/** Risks of changing a column from its database definition to the diagram's. */
const columnChangeRisks = (
    db: DBField,
    design: DBField,
    changes: FieldChangeKind[],
    dialect: Dialect,
    crdb: boolean
): MigrationRisk[] => {
    const risks: MigrationRisk[] = [];
    if (changes.includes('type')) {
        const from = db.type.name.toLowerCase();
        const to = design.type.name.toLowerCase();
        const fromFamily = typeFamily(from);
        const toFamily = typeFamily(to);
        const fromLength = lengthOf(db);
        const toLength = lengthOf(design);
        const rankName = (name: string) =>
            dialect === 'ch'
                ? unwrapClickHouse(name)
                : name.replace(/ unsigned$/, '');
        const fromInt = intRank(rankName(from), dialect, crdb);
        const toInt = intRank(rankName(to), dialect, crdb);
        const narrowing: string[] =
            dialect === 'ch'
                ? clickhouseNarrowing(db.type.name, design.type.name)
                : [];
        let widening = false;
        if (fromFamily && toFamily && fromFamily !== toFamily) {
            narrowing.push(
                `类型从 ${db.type.name} 改为 ${design.type.name}，不能转换的值会导致执行失败或被改写`
            );
        } else if (fromInt && toInt) {
            // Widening (int -> bigint) still rewrites the table on PG / MySQL.
            if (toInt < fromInt) {
                narrowing.push(
                    `整数范围变小（${db.type.name} → ${design.type.name}），超出范围的值会执行失败或被截断`
                );
            } else if (crdb) {
                widening = true;
            }
        } else if (TEXT_RANK[from] && (TEXT_RANK[to] ?? 0) < TEXT_RANK[from]) {
            narrowing.push(
                `文本容量变小（${db.type.name} → ${design.type.name}${toLength ? `(${toLength})` : ''}），超长内容会被截断或执行失败`
            );
        } else if (fromFamily === 'string' && fromLength && toLength) {
            if (toLength < fromLength) {
                narrowing.push(
                    `长度从 ${fromLength} 缩短到 ${toLength}，超长数据会被截断或执行失败`
                );
            } else if (from === to) {
                // MySQL stays in place only while the length prefix keeps its
                // size (255 bytes, utf8mb4 assumed); PostgreSQL never rewrites.
                widening =
                    dialect !== 'mysql' ||
                    fromLength * 4 > 255 === toLength * 4 > 255;
            }
        } else if (
            dialect === 'pg' &&
            fromFamily === 'string' &&
            !TEXT_RANK[from] &&
            to === 'text'
        ) {
            widening = true;
        } else if (fromFamily === 'number') {
            if ((design.precision ?? Infinity) < (db.precision ?? 0)) {
                narrowing.push(
                    `精度从 ${db.precision} 降到 ${design.precision}，超出范围的值会执行失败`
                );
            }
            if ((design.scale ?? Infinity) < (db.scale ?? 0)) {
                narrowing.push(
                    `小数位从 ${db.scale} 减到 ${design.scale}，已有数据会被四舍五入`
                );
            }
            // Raising only the precision is a catalog change on PostgreSQL.
            widening =
                dialect === 'pg' &&
                from === to &&
                narrowing.length === 0 &&
                (design.scale ?? 0) === (db.scale ?? 0);
        }
        if (
            dialect === 'mysql' &&
            fromInt &&
            toInt &&
            from.endsWith(' unsigned') !== to.endsWith(' unsigned')
        ) {
            narrowing.push(
                `有符号和无符号互转（${db.type.name} → ${design.type.name}），负数或超出范围的值会执行失败或被改写；被外键引用的列两边类型必须一致`
            );
        }
        if (dialect === 'ch' && db.primaryKey) {
            narrowing.push(
                '这一列在排序键 / 主键里，ClickHouse 一般不允许修改它的类型，执行会失败，通常需要重建表'
            );
        }
        narrowing.forEach((text) => risks.push({ level: 'high', text }));
        if (!widening) {
            risks.push({
                level: 'medium',
                text: crdb
                    ? 'CockroachDB 在线修改类型，但需要重写数据的转换要先执行 SET enable_experimental_alter_column_type_general = true（不能放在显式事务里），大表耗时较长'
                    : dialect === 'mysql'
                      ? 'MySQL 修改字段类型通常要复制整张表，大表执行期间会阻塞写入'
                      : dialect === 'pg'
                        ? 'PostgreSQL 修改类型会重写整张表，期间加排他锁，读写都会被阻塞'
                        : 'ClickHouse 修改类型会在后台重写该列全部数据（mutation），耗时取决于数据量',
            });
        }
    }
    if (changes.includes('nullable') && db.nullable && !design.nullable) {
        risks.push({
            level: 'high',
            text:
                dialect === 'mysql'
                    ? '改为 NOT NULL：已有 NULL 值时会执行失败（非严格模式下会被改成类型默认值）'
                    : '改为 NOT NULL：已有 NULL 值时会执行失败',
        });
    }
    return risks;
};

const commentOut = (sql: string) =>
    sql
        .split('\n')
        .map((line) => `-- ${line}`)
        .join('\n');

const tableLabel = (table: DBTable) =>
    `${table.schema ? `${table.schema}.` : ''}${table.name}`;

/** Collects statements; notes attach to the next statement. */
class StatementCollector {
    readonly items: MigrationStatement[] = [];
    private pending: string[] = [];
    private pendingRisks: MigrationRisk[] = [];

    constructor(
        private readonly section: MigrationSection,
        private readonly table: string,
        private readonly key: string
    ) {}

    note(text: string) {
        this.pending.push(text);
    }

    risk(level: MigrationRisk['level'], text: string) {
        this.pendingRisks.push({ level, text });
    }

    risks(risks: MigrationRisk[]) {
        this.pendingRisks.push(...risks);
    }

    run(sql: string) {
        this.push(sql, true);
    }

    disabled(sql: string) {
        this.push(sql, false);
    }

    finish(): MigrationStatement[] {
        if (this.pending.length) this.push('', false);
        return this.items;
    }

    private push(sql: string, executable: boolean) {
        this.items.push({
            section: this.section,
            key: this.key,
            table: this.table,
            note: this.pending.length ? this.pending.join('\n') : undefined,
            sql,
            executable: executable && sql.length > 0,
            ...(this.pendingRisks.length ? { risks: this.pendingRisks } : {}),
        });
        this.pending = [];
        this.pendingRisks = [];
    }
}

const createTableStatements = (
    table: DBTable,
    design: Diagram,
    dialect: Dialect,
    existingSchemas: Set<string>
): MigrationStatement[] => {
    const out = new StatementCollector(
        'create',
        tableLabel(table),
        `design:${table.id}`
    );
    if (dialect !== 'ch') {
        const usedTypes = new Set(
            table.fields.map((f) => f.type.name.toLowerCase())
        );
        // MySQL: the connection's database is the target, like the ALTERs.
        const exported = exportBaseSQL({
            diagram: {
                ...design,
                tables: [
                    dialect === 'mysql'
                        ? { ...table, schema: undefined }
                        : table,
                ],
                relationships: [],
                customTypes: (design.customTypes ?? []).filter((t) =>
                    usedTypes.has(t.name.toLowerCase())
                ),
            },
            targetDatabaseType: design.databaseType,
        });
        // CREATE SCHEMA IF NOT EXISTS still needs the CREATE privilege.
        const sql = exported
            .split('\n')
            .filter((line) => {
                const match = /^CREATE SCHEMA IF NOT EXISTS "(.+)";$/.exec(
                    line.trim()
                );
                return !match || !existingSchemas.has(match[1]);
            })
            .join('\n')
            .trim();
        out.run(sql);
        return out.finish();
    }
    const columns = table.fields.map(
        (f) =>
            `    ${columnDefinition(f, dialect, { forAdd: true }) ?? `${quoteIdent(f.name, dialect)} ${f.type.name}`}`
    );
    const orderBy = table.fields
        .filter((f) => f.primaryKey)
        .map((f) => quoteIdent(f.name, dialect));
    out.note(
        '请确认 ENGINE / ORDER BY / PARTITION BY / TTL；集群环境请加 ON CLUSTER'
    );
    out.run(
        [
            `CREATE TABLE ${tableRef(table, dialect)}`,
            '(',
            columns.join(',\n'),
            ')',
            'ENGINE = MergeTree',
            `ORDER BY ${orderBy.length ? `(${orderBy.join(', ')})` : 'tuple()'}${
                table.comments
                    ? `\nCOMMENT ${quoteString(table.comments, dialect)}`
                    : ''
            };`,
        ].join('\n')
    );
    return out.finish();
};

const alterTableStatements = (
    pair: TablePair,
    dialect: Dialect,
    crdb: boolean,
    ignoreIndexes?: boolean
): MigrationStatement[] => {
    const { db: dbTable, design: designTable } = pair;
    const t = tableRef(dbTable, dialect);
    const out = new StatementCollector(
        'alter',
        tableLabel(dbTable),
        `pair:${designTable.id}`
    );
    const col = (name: string) => quoteIdent(name, dialect);

    // Added columns, placed after their predecessor in the diagram when possible.
    pair.designOnlyFields.forEach((field) => {
        const def = columnDefinition(field, dialect, { forAdd: true });
        if (!def) {
            out.note(
                `字段 ${field.name} 的类型 ${field.type.name} 无法自动生成，请手动添加`
            );
            return;
        }
        let position = '';
        if (dialect !== 'pg') {
            const index = designTable.fields.indexOf(field);
            const prev = designTable.fields
                .slice(0, index)
                .reverse()
                .find((f) => !pair.designOnlyFields.includes(f));
            position = prev
                ? ` AFTER ${col(prev.name)}`
                : index === 0
                  ? ' FIRST'
                  : '';
        }
        if (!field.nullable && !field.default && !field.increment) {
            if (dialect === 'pg') {
                out.risk(
                    'high',
                    '表里已有数据时，NOT NULL 且没有默认值会执行失败'
                );
            } else if (dialect === 'mysql') {
                if (typeFamily(field.type.name) === 'time') {
                    out.risk(
                        'high',
                        'NOT NULL 的日期时间字段没有默认值：表里已有数据时会被填入零日期，严格模式（NO_ZERO_DATE）下会执行失败'
                    );
                } else {
                    out.risk(
                        'medium',
                        'NOT NULL 且没有默认值：已有行会被填入类型的隐式默认值（0、空字符串等）'
                    );
                }
            }
        }
        out.run(`ALTER TABLE ${t} ADD COLUMN ${def}${position};`);
        if (dialect === 'pg' && field.comments) {
            out.run(
                `COMMENT ON COLUMN ${t}.${col(field.name)} IS ${quoteString(field.comments, dialect)};`
            );
        }
    });

    // Changed columns.
    pair.fieldPairs
        .filter((p) =>
            p.changes.some((c) => c !== 'primaryKey' && c !== 'unique')
        )
        .forEach(({ design: df, db: bf, changes }) => {
            const c = col(bf.name);
            out.note(
                `${bf.name}: 数据库 [${describeField(bf, dialect)}] -> 图表 [${describeField(df, dialect)}]`
            );
            const typeRisks = columnChangeRisks(
                bf,
                df,
                changes.filter((change) => change === 'type'),
                dialect,
                crdb
            );
            const nullableRisks = columnChangeRisks(
                bf,
                df,
                changes.filter((change) => change === 'nullable'),
                dialect,
                crdb
            );
            if (dialect === 'mysql') {
                out.risks([...typeRisks, ...nullableRisks]);
                const def = columnDefinition(df, dialect, { forAdd: false });
                if (def) out.run(`ALTER TABLE ${t} MODIFY COLUMN ${def};`);
                else out.note(`类型 ${df.type.name} 无法自动生成，请手动修改`);
                return;
            }
            if (dialect === 'ch') {
                const type = renderType(df, dialect);
                const fromKind = columnKind(bf);
                const toKind = columnKind(df);
                if (
                    changes.includes('default') &&
                    (fromKind ?? 'DEFAULT') !== (toKind ?? 'DEFAULT')
                ) {
                    out.risk(
                        'high',
                        `列的种类从 ${fromKind ?? '普通列'} 改为 ${toKind ?? '普通列'}：MATERIALIZED / ALIAS 列不能直接写入，SELECT * 也不返回，改种类会改变写入和查询行为`
                    );
                }
                if (
                    changes.includes('type') ||
                    (changes.includes('default') && df.default)
                ) {
                    out.risks(typeRisks);
                    const parts = [
                        `ALTER TABLE ${t} MODIFY COLUMN ${c} ${type}`,
                    ];
                    if (df.default) {
                        parts.push(defaultClause(df.default, dialect));
                    }
                    out.run(`${parts.join(' ')};`);
                } else if (changes.includes('default')) {
                    out.run(
                        `ALTER TABLE ${t} MODIFY COLUMN ${c} REMOVE ${fromKind ?? 'DEFAULT'};`
                    );
                }
                if (changes.includes('comments')) {
                    out.run(
                        `ALTER TABLE ${t} COMMENT COLUMN ${c} ${quoteString(df.comments ?? '', dialect)};`
                    );
                }
                return;
            }
            if (changes.includes('type')) {
                const type = renderType(df, dialect);
                if (type) {
                    out.risks(typeRisks);
                    // On CockroachDB, USING forces the experimental general conversion.
                    const family = typeFamily(bf.type.name);
                    const using =
                        crdb && family && family === typeFamily(df.type.name)
                            ? ''
                            : ` USING ${c}::${type}`;
                    out.run(
                        `ALTER TABLE ${t} ALTER COLUMN ${c} TYPE ${type}${using};`
                    );
                } else {
                    out.note(`类型 ${df.type.name} 无法自动生成，请手动修改`);
                }
            }
            if (changes.includes('nullable')) {
                out.risks(nullableRisks);
                out.run(
                    `ALTER TABLE ${t} ALTER COLUMN ${c} ${df.nullable ? 'DROP' : 'SET'} NOT NULL;`
                );
            }
            if (changes.includes('default')) {
                out.run(
                    df.default
                        ? `ALTER TABLE ${t} ALTER COLUMN ${c} SET DEFAULT ${formatDefault(df.default, dialect)};`
                        : `ALTER TABLE ${t} ALTER COLUMN ${c} DROP DEFAULT;`
                );
            }
            if (changes.includes('comments')) {
                out.run(
                    `COMMENT ON COLUMN ${t}.${c} IS ${df.comments ? quoteString(df.comments, dialect) : 'NULL'};`
                );
            }
        });

    // Primary key.
    const designPk = designTable.fields
        .filter((f) => f.primaryKey)
        .map((f) => f.name);
    const dbPk = dbTable.fields.filter((f) => f.primaryKey).map((f) => f.name);
    if (
        designPk.map((n) => nameKey(n, dialect)).join(',') !==
        dbPk.map((n) => nameKey(n, dialect)).join(',')
    ) {
        const cols = designPk.map(col).join(', ');
        out.note(
            `主键不同：数据库 (${dbPk.join(', ') || '无'}) -> 图表 (${designPk.join(', ') || '无'})`
        );
        if (dialect !== 'ch') {
            out.risk(
                'high',
                dbPk.length === 0
                    ? '添加主键：已有重复或 NULL 值时会执行失败，大表会重建并锁表'
                    : '修改主键会重建整张表并锁表，依赖原主键的外键和程序逻辑也会受影响'
            );
        }
        if (dialect === 'ch') {
            out.note('ClickHouse 不能直接修改主键 / 排序键，需要重建表');
        } else if (dbPk.length === 0) {
            out.run(`ALTER TABLE ${t} ADD PRIMARY KEY (${cols});`);
        } else if (dialect === 'pg') {
            out.disabled(
                [
                    `ALTER TABLE ${t} DROP CONSTRAINT "<主键约束名>";`,
                    ...(designPk.length
                        ? [`ALTER TABLE ${t} ADD PRIMARY KEY (${cols});`]
                        : []),
                ].join('\n')
            );
        } else {
            out.disabled(
                designPk.length
                    ? `ALTER TABLE ${t} DROP PRIMARY KEY, ADD PRIMARY KEY (${cols});`
                    : `ALTER TABLE ${t} DROP PRIMARY KEY;`
            );
        }
    }

    // Table comment.
    if (pair.commentChanged) {
        const comment = designTable.comments ?? '';
        if (dialect === 'pg') {
            out.run(
                `COMMENT ON TABLE ${t} IS ${comment ? quoteString(comment, dialect) : 'NULL'};`
            );
        } else if (dialect === 'mysql') {
            out.run(
                `ALTER TABLE ${t} COMMENT = ${quoteString(comment, dialect)};`
            );
        } else {
            out.run(
                `ALTER TABLE ${t} MODIFY COMMENT ${quoteString(comment, dialect)};`
            );
        }
    }

    // Indexes (PG / MySQL only).
    if (dialect !== 'ch' && !ignoreIndexes) {
        const designShapes = tableIndexShapes(designTable, dialect);
        const dbShapes = tableIndexShapes(dbTable, dialect);
        const usedDb = new Set<IndexShape>();
        designShapes.forEach((shape) => {
            const byName = dbShapes.find(
                (s) =>
                    !usedDb.has(s) &&
                    nameKey(s.name, dialect) === nameKey(shape.name, dialect)
            );
            const bySignature = dbShapes.find(
                (s) =>
                    !usedDb.has(s) &&
                    shapeSignature(s, dialect) ===
                        shapeSignature(shape, dialect)
            );
            if (
                byName &&
                shapeSignature(byName, dialect) ===
                    shapeSignature(shape, dialect)
            ) {
                usedDb.add(byName);
            } else if (bySignature) {
                usedDb.add(bySignature);
            } else if (byName) {
                usedDb.add(byName);
                out.note(`索引 ${shape.name} 定义不同，需要先删除再重建`);
                out.risks(indexRisks(shape, dialect, true, crdb));
                out.disabled(
                    [
                        dropIndexSQL(dbTable, byName.name, dialect),
                        createIndexSQL(dbTable, shape, dialect),
                    ].join('\n')
                );
            } else {
                out.risks(indexRisks(shape, dialect, false, crdb));
                out.run(createIndexSQL(dbTable, shape, dialect));
            }
        });
        dbShapes
            .filter((s) => !usedDb.has(s))
            .forEach((s) => {
                out.note(`索引 ${s.name} 只在数据库中存在`);
                out.risk('medium', '删除索引后，依赖它的查询可能变慢');
                out.disabled(dropIndexSQL(dbTable, s.name, dialect));
            });
    }

    // Columns only in the database.
    pair.dbOnlyFields.forEach((field) => {
        out.note(
            `字段 ${field.name} 只在数据库中存在（${describeField(field, dialect)}）`
        );
        out.risk('high', '删除字段：这一列的数据会永久丢失');
        out.disabled(`ALTER TABLE ${t} DROP COLUMN ${col(field.name)};`);
    });

    return out.finish();
};

const foreignKeyStatements = (
    comparison: SchemaComparison,
    dialect: Dialect
): MigrationStatement[] => {
    if (dialect === 'ch') return [];
    const { design, db, tablePairs } = comparison;
    const designToDb = new Map(tablePairs.map((p) => [p.design.id, p.db]));
    const dbToDesign = new Map(tablePairs.map((p) => [p.db.id, p.design.id]));

    const key = matchKey(dialect, comparison.ignoreCase);
    const keyOf = (
        fk: NonNullable<ReturnType<typeof resolveForeignKey>>,
        mapId: (id: string) => string
    ) =>
        [
            mapId(fk.fkTable.id),
            key(fk.fkField.name),
            mapId(fk.refTable.id),
            key(fk.refField.name),
        ].join('|');

    const dbKeys = new Set<string>();
    (db.relationships ?? []).forEach((rel) => {
        const fk = resolveForeignKey(rel, db.tables ?? []);
        if (fk) dbKeys.add(keyOf(fk, (id) => dbToDesign.get(id) ?? `db:${id}`));
    });
    const designKeys = new Set<string>();
    const items: MigrationStatement[] = [];

    (design.relationships ?? []).forEach((rel) => {
        const fk = resolveForeignKey(rel, design.tables ?? []);
        if (!fk) return;
        const key = keyOf(fk, (id) => id);
        designKeys.add(key);
        if (dbKeys.has(key)) return;
        const fkTable = designToDb.get(fk.fkTable.id) ?? fk.fkTable;
        const refTable = designToDb.get(fk.refTable.id) ?? fk.refTable;
        const name = rel.name || `fk_${fk.fkTable.name}_${fk.fkField.name}`;
        const out = new StatementCollector(
            'fk',
            tableLabel(fkTable),
            designToDb.has(fk.fkTable.id)
                ? `pair:${fk.fkTable.id}`
                : `design:${fk.fkTable.id}`
        );
        if (designToDb.has(fk.fkTable.id)) {
            out.risk(
                'medium',
                '添加外键会检查已有数据，不满足引用关系时会执行失败；检查期间会锁住相关表'
            );
        }
        out.run(
            `ALTER TABLE ${tableRef(fkTable, dialect)} ADD CONSTRAINT ${quoteIdent(name, dialect)} FOREIGN KEY (${quoteIdent(fk.fkField.name, dialect)}) REFERENCES ${tableRef(refTable, dialect)} (${quoteIdent(fk.refField.name, dialect)});`
        );
        items.push(...out.finish());
    });

    (db.relationships ?? []).forEach((rel) => {
        const fk = resolveForeignKey(rel, db.tables ?? []);
        if (!fk) return;
        if (designKeys.has(keyOf(fk, (id) => dbToDesign.get(id) ?? `db:${id}`)))
            return;
        const designId = dbToDesign.get(fk.fkTable.id);
        const out = new StatementCollector(
            'fk',
            tableLabel(fk.fkTable),
            designId ? `pair:${designId}` : `db:${fk.fkTable.id}`
        );
        out.note(`外键 ${rel.name} 只在数据库中存在`);
        out.disabled(
            dialect === 'pg'
                ? `ALTER TABLE ${tableRef(fk.fkTable, dialect)} DROP CONSTRAINT ${quoteIdent(rel.name, dialect)};`
                : `ALTER TABLE ${tableRef(fk.fkTable, dialect)} DROP FOREIGN KEY ${quoteIdent(rel.name, dialect)};`
        );
        items.push(...out.finish());
    });
    return items;
};

export const generateMigrationStatements = (
    comparison: SchemaComparison
): MigrationStatement[] => {
    const dialect = dialectOf(comparison.databaseType);
    const crdb = comparison.databaseType === DatabaseType.COCKROACHDB;
    const { design } = comparison;
    const existingSchemas = new Set(
        (comparison.db.tables ?? []).flatMap((t) =>
            t.schema ? [t.schema] : []
        )
    );
    return [
        ...comparison.designOnlyTables
            .filter((t) => !t.isView)
            .flatMap((t) =>
                createTableStatements(t, design, dialect, existingSchemas)
            ),
        ...comparison.tablePairs
            .filter((p) => !p.design.isView && !p.db.isView)
            .flatMap((p) =>
                alterTableStatements(p, dialect, crdb, comparison.ignoreIndexes)
            ),
        ...foreignKeyStatements(comparison, dialect),
        ...comparison.dbOnlyTables
            .filter((t) => !t.isView)
            .map(
                (t): MigrationStatement => ({
                    section: 'drop',
                    key: `db:${t.id}`,
                    table: tableLabel(t),
                    sql: `DROP TABLE ${tableRef(t, dialect)};`,
                    executable: false,
                    risks: [
                        {
                            level: 'high',
                            text: '删除整张表：表里的数据会永久丢失',
                        },
                    ],
                })
            ),
    ];
};

export const renderStatement = (statement: MigrationStatement): string =>
    [
        ...(statement.note ? [commentOut(statement.note)] : []),
        ...(statement.risks ?? []).map(
            (risk) => `-- 【${riskLevelText[risk.level]}】${risk.text}`
        ),
        ...(statement.sql
            ? [statement.executable ? statement.sql : commentOut(statement.sql)]
            : []),
    ].join('\n');

const sectionTitles: Record<MigrationSection, string> = {
    create: '-- ========== 新建表（图表有、数据库没有） ==========',
    alter: '-- ========== 修改表 ==========',
    fk: '-- ========== 外键 ==========',
    drop: '-- ========== 只在数据库中存在的表（默认注释） ==========',
};

export const generateMigrationSQL = (
    comparison: SchemaComparison,
    { databaseName, keys }: { databaseName?: string; keys?: Set<string> } = {}
): string => {
    const dialect = dialectOf(comparison.databaseType);
    const statements = generateMigrationStatements(comparison).filter(
        (s) => !keys || keys.has(s.key)
    );
    const header = [
        `-- ${APP_NAME} 结构对比：把数据库${databaseName ? ` ${databaseName}` : ''} 改成与模型「${comparison.design.name}」一致`,
        `-- 生成时间：${new Date().toLocaleString()}`,
        `-- 所有 DROP 只保留为注释，${APP_NAME} 不会执行。`,
    ];
    if (dialect === 'mysql') {
        header.push(
            '-- MySQL：没有读取 enum 取值、字符集、ON UPDATE 等信息，执行 MODIFY 前请对照每条语句上方的“数据库”定义核对。'
        );
    }
    if (dialect === 'ch') {
        header.push(
            '-- ClickHouse：只生成字段的增删改和注释；可空性以类型里的 Nullable(...) 为准；不生成索引和外键。集群环境请加 ON CLUSTER <cluster>。'
        );
    }
    const sections: string[] = [header.join('\n')];

    (['create', 'alter', 'fk', 'drop'] as MigrationSection[]).forEach(
        (section) => {
            const items = statements.filter((s) => s.section === section);
            if (!items.length) return;
            if (section === 'alter') {
                const tables = [...new Set(items.map((s) => s.table))];
                sections.push(
                    [
                        sectionTitles.alter,
                        ...tables.map((table) =>
                            [
                                `-- 表 ${table}`,
                                ...items
                                    .filter((s) => s.table === table)
                                    .map(renderStatement),
                            ].join('\n')
                        ),
                    ].join('\n\n')
                );
                return;
            }
            sections.push(
                [sectionTitles[section], ...items.map(renderStatement)].join(
                    section === 'create' ? '\n\n' : '\n'
                )
            );
        }
    );

    if (statements.length === 0) {
        sections.push('-- 没有发现需要变更的结构差异。');
    }

    return sections.join('\n\n') + '\n';
};

// ---------------------------------------------------------------------------
// Per-table rows for the comparison list and detail views
// ---------------------------------------------------------------------------

export type TableDiffStatus = 'same' | 'changed' | 'designOnly' | 'dbOnly';

export interface TableDiffRow {
    key: string;
    status: TableDiffStatus;
    label: string;
    comment: string;
    isView: boolean;
    isMaterializedView: boolean;
    design?: DBTable;
    db?: DBTable;
    pair?: TablePair;
    /** Columns only in the diagram */
    fieldsDesignOnly: number;
    /** Columns only in the database */
    fieldsDbOnly: number;
    fieldsChanged: number;
    indexesChanged: boolean;
    commentChanged: boolean;
}

export const listTableDiffRows = (
    comparison: SchemaComparison
): TableDiffRow[] => {
    const dialect = dialectOf(comparison.databaseType);
    const rows: TableDiffRow[] = [];
    comparison.tablePairs.forEach((pair) => {
        const fieldsChanged = pair.fieldPairs.filter(
            (p) => p.changes.length
        ).length;
        const indexesChanged =
            !comparison.ignoreIndexes && indexesDiffer(pair, dialect);
        const changed =
            fieldsChanged > 0 ||
            pair.designOnlyFields.length > 0 ||
            pair.dbOnlyFields.length > 0 ||
            pair.commentChanged ||
            indexesChanged;
        rows.push({
            key: `pair:${pair.design.id}`,
            status: changed ? 'changed' : 'same',
            label: tableLabel(pair.design),
            comment: pair.design.comments || pair.db.comments || '',
            isView: !!pair.design.isView || !!pair.db.isView,
            isMaterializedView:
                !!pair.design.isMaterializedView ||
                !!pair.db.isMaterializedView,
            design: pair.design,
            db: pair.db,
            pair,
            fieldsDesignOnly: pair.designOnlyFields.length,
            fieldsDbOnly: pair.dbOnlyFields.length,
            fieldsChanged,
            indexesChanged,
            commentChanged: pair.commentChanged,
        });
    });
    const single = (
        table: DBTable,
        status: 'designOnly' | 'dbOnly'
    ): TableDiffRow => ({
        key: `${status === 'designOnly' ? 'design' : 'db'}:${table.id}`,
        status,
        label: tableLabel(table),
        comment: table.comments ?? '',
        isView: !!table.isView,
        isMaterializedView: !!table.isMaterializedView,
        design: status === 'designOnly' ? table : undefined,
        db: status === 'dbOnly' ? table : undefined,
        fieldsDesignOnly: status === 'designOnly' ? table.fields.length : 0,
        fieldsDbOnly: status === 'dbOnly' ? table.fields.length : 0,
        fieldsChanged: 0,
        indexesChanged: false,
        commentChanged: false,
    });
    comparison.designOnlyTables.forEach((t) =>
        rows.push(single(t, 'designOnly'))
    );
    comparison.dbOnlyTables.forEach((t) => rows.push(single(t, 'dbOnly')));
    return rows.sort((a, b) => a.label.localeCompare(b.label));
};

export interface FieldDiffRow {
    name: string;
    design?: DBField;
    db?: DBField;
    changes: FieldChangeKind[];
}

/** Diagram column order first, database-only columns appended. */
export const listFieldDiffRows = (row: TableDiffRow): FieldDiffRow[] => {
    if (!row.pair) {
        const table = row.design ?? row.db;
        return (table?.fields ?? []).map((field) => ({
            name: field.name,
            design: row.design ? field : undefined,
            db: row.db ? field : undefined,
            changes: [],
        }));
    }
    const { pair } = row;
    const byDesignId = new Map(pair.fieldPairs.map((p) => [p.design.id, p]));
    const rows: FieldDiffRow[] = pair.design.fields.map((field) => {
        const matched = byDesignId.get(field.id);
        return matched
            ? {
                  name: field.name,
                  design: field,
                  db: matched.db,
                  changes: matched.changes,
              }
            : { name: field.name, design: field, changes: [] };
    });
    pair.dbOnlyFields.forEach((field) =>
        rows.push({ name: field.name, db: field, changes: [] })
    );
    return rows;
};

export const displayFieldType = (
    field: DBField,
    databaseType: DatabaseType
): string => renderType(field, dialectOf(databaseType)) ?? field.type.name;

export interface IndexDiffRow {
    signature: string;
    text: string;
    inDesign: boolean;
    inDb: boolean;
}

export const listIndexDiffRows = (
    row: TableDiffRow,
    databaseType: DatabaseType
): IndexDiffRow[] => {
    const dialect = dialectOf(databaseType);
    const rows = new Map<string, IndexDiffRow>();
    const add = (table: DBTable | undefined, side: 'inDesign' | 'inDb') =>
        table &&
        tableIndexShapes(table, dialect).forEach((shape) => {
            const signature = shapeSignature(shape, dialect);
            const existing = rows.get(signature) ?? {
                signature,
                text: `${shape.unique ? '唯一索引' : '索引'} ${shape.name}（${shape.columns.join(', ')}）`,
                inDesign: false,
                inDb: false,
            };
            existing[side] = true;
            rows.set(signature, existing);
        });
    add(row.design, 'inDesign');
    add(row.db, 'inDb');
    return [...rows.values()];
};
