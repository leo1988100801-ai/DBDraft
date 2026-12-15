import type { Diagram } from '@/lib/domain/diagram';
import type { DBTable } from '@/lib/domain/db-table';
import type { DBField } from '@/lib/domain/db-field';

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
 * Diagrams imported by older builds and types picked in the editor are lower-cased, but
 * ClickHouse type names and time zones are case-sensitive.
 */
export const restoreClickHouseType = (type: string): string =>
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

const ACCESS_KEY_ID = /^(LTAI|AKIA|ASIA|AKID|AKLT|GOOG)[A-Za-z0-9]{8,}$/;

/**
 * ClickHouse hides secret keys in `engine_full` but shows access key ids (S3, OSS, ...).
 * Replace an access key id and the argument right after it, which is its secret.
 */
export const maskClickHouseEngineSecrets = (engine: string): string => {
    let maskNext = false;
    return engine
        .split(/('(?:[^'\\]|\\.|'')*')/)
        .map((part, i) => {
            if (i % 2 === 0) {
                if (!/^\s*,\s*$/.test(part)) maskNext = false;
                return part;
            }
            if (maskNext) {
                maskNext = false;
                return "'<AccessKeySecret>'";
            }
            if (ACCESS_KEY_ID.test(part.slice(1, -1))) {
                maskNext = true;
                return "'<AccessKeyId>'";
            }
            return part;
        })
        .join('');
};

/** ClickHouse column kinds other than DEFAULT are imported as `MATERIALIZED <expr>` etc. */
export const CLICKHOUSE_COLUMN_KIND = /^(MATERIALIZED|ALIAS|EPHEMERAL)\b/i;

const quoteIdent = (name: string) => `\`${name.replace(/`/g, '``')}\``;

const quoteString = (value: string) =>
    `'${value.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;

const tableRef = (table: DBTable) =>
    table.schema
        ? `${quoteIdent(table.schema)}.${quoteIdent(table.name)}`
        : quoteIdent(table.name);

// Types that cannot be wrapped in Nullable(...).
const NOT_NULLABLE =
    /^(Nullable|LowCardinality|Array|Map|Tuple|Nested|JSON|Object|Variant|Dynamic|AggregateFunction|SimpleAggregateFunction|Point|Ring|Polygon|MultiPolygon)\b/i;

const columnType = (field: DBField): string => {
    let type = restoreClickHouseType(field.type.name.trim());
    if (!type.includes('(')) {
        if (/^FixedString$/i.test(type) && field.characterMaximumLength) {
            type += `(${field.characterMaximumLength})`;
        } else if (/^Decimal$/i.test(type) && field.precision) {
            type += `(${field.precision}, ${field.scale ?? 0})`;
        }
    }
    if (field.nullable && !field.primaryKey && !NOT_NULLABLE.test(type)) {
        type = `Nullable(${type})`;
    }
    return type;
};

const formatDefault = (raw: string): string => {
    const v = raw.trim();
    if (CLICKHOUSE_COLUMN_KIND.test(v)) return v;
    const value =
        /^'[\s\S]*'$/.test(v) ||
        /^-?\d+(\.\d+)?$/.test(v) ||
        /^(true|false|null)$/i.test(v) ||
        v.includes('(')
            ? v
            : quoteString(v);
    return `DEFAULT ${value}`;
};

const columnDefinition = (field: DBField): string => {
    const parts = [quoteIdent(field.name), columnType(field)];
    if (field.default) parts.push(formatDefault(field.default));
    if (field.comments) parts.push(`COMMENT ${quoteString(field.comments)}`);
    return `    ${parts.join(' ')}`;
};

const engineClause = (table: DBTable): string[] => {
    if (table.engine?.trim()) {
        return [`ENGINE = ${maskClickHouseEngineSecrets(table.engine.trim())}`];
    }
    const orderBy = table.fields
        .filter((f) => f.primaryKey)
        .map((f) => quoteIdent(f.name));
    return [
        '-- 引擎和排序键没有记录，以下是默认值，请按需修改',
        'ENGINE = MergeTree',
        `ORDER BY ${orderBy.length ? `(${orderBy.join(', ')})` : 'tuple()'}`,
    ];
};

const skippingIndexNotes = (table: DBTable): string[] =>
    table.indexes
        .filter((index) => !index.isPrimaryKey)
        .map((index) => {
            const columns = index.fieldIds
                .map((id) => table.fields.find((f) => f.id === id)?.name)
                .filter((name): name is string => !!name);
            return columns.length
                ? `-- 跳数索引 ${index.name}（${columns.join(', ')}）的类型没有记录，需要时手动添加：ALTER TABLE ${tableRef(table)} ADD INDEX ${quoteIdent(index.name)} ${columns.length > 1 ? `(${columns.map(quoteIdent).join(', ')})` : quoteIdent(columns[0])} TYPE minmax GRANULARITY 1;`
                : '';
        })
        .filter(Boolean);

const createTable = (table: DBTable): string => {
    const lines = [
        `CREATE TABLE IF NOT EXISTS ${tableRef(table)}`,
        '(',
        table.fields.map(columnDefinition).join(',\n'),
        ')',
        ...engineClause(table),
    ];
    if (table.comments) lines.push(`COMMENT ${quoteString(table.comments)}`);
    return [`${lines.join('\n')};`, ...skippingIndexNotes(table)].join('\n');
};

export function exportClickHouse({
    diagram,
    onlyRelationships = false,
}: {
    diagram: Diagram;
    onlyRelationships?: boolean;
}): string {
    if (onlyRelationships || !diagram.tables) return '';
    const tables = diagram.tables.filter((table) => !table.isView);

    let sqlScript = '-- ClickHouse database export\n';

    const schemas = [
        ...new Set(tables.map((t) => t.schema).filter((s): s is string => !!s)),
    ];
    schemas.forEach((schema) => {
        sqlScript += `CREATE DATABASE IF NOT EXISTS ${quoteIdent(schema)};\n`;
    });
    if (schemas.length) sqlScript += '\n';

    sqlScript += tables.map(createTable).join('\n\n');
    sqlScript += '\n';

    if ((diagram.relationships?.length ?? 0) > 0) {
        sqlScript += '\n-- ClickHouse 不支持外键，关系没有导出\n';
    }
    return sqlScript;
}
