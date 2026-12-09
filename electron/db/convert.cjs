// 把驱动返回的值转成可以安全传给界面的值，并给每列标一个大类，
// 供结果网格决定对齐和显示方式：number、text、bool、time、json、array、binary。

const BINARY_PREVIEW_BYTES = 64;

function binaryText(bytes) {
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
    const hex = buffer.subarray(0, BINARY_PREVIEW_BYTES).toString('hex');
    return buffer.length > BINARY_PREVIEW_BYTES
        ? `0x${hex}…（共 ${buffer.length} 字节）`
        : `0x${hex}`;
}

function convertValue(value) {
    if (value === null || value === undefined) return null;
    if (value instanceof Uint8Array) return binaryText(value);
    if (typeof value === 'bigint') return value.toString();
    if (value instanceof Date) {
        return Number.isNaN(value.getTime())
            ? String(value)
            : value.toISOString();
    }
    if (Array.isArray(value)) return value.map(convertValue);
    if (typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value).map(([k, v]) => [k, convertValue(v)])
        );
    }
    return value;
}

const convertRows = (rows) => rows.map((row) => row.map(convertValue));

// PostgreSQL 类型编号，见 pg_type。
const PG_KINDS = new Map([
    ...[20, 21, 23, 26, 700, 701, 790, 1700].map((oid) => [oid, 'number']),
    [16, 'bool'],
    ...[114, 3802].map((oid) => [oid, 'json']),
    [17, 'binary'],
    ...[1082, 1083, 1114, 1184, 1186, 1266].map((oid) => [oid, 'time']),
    ...[
        1000, 1005, 1007, 1016, 1021, 1022, 1231, 1009, 1015, 1182, 1115, 1185,
        199, 3807, 2951, 1001,
    ].map((oid) => [oid, 'array']),
]);
const pgKind = (oid) => PG_KINDS.get(oid) ?? 'text';

// MySQL 字段类型编号，字符集 63 表示二进制。
const MYSQL_NUMBER = new Set([0, 1, 2, 3, 4, 5, 8, 9, 13, 246]);
const MYSQL_TIME = new Set([7, 10, 11, 12, 14]);
const MYSQL_BYTES = new Set([15, 249, 250, 251, 252, 253, 254]);
function mysqlKind(field) {
    const type = field?.columnType ?? field?.type;
    if (MYSQL_NUMBER.has(type)) return 'number';
    if (MYSQL_TIME.has(type)) return 'time';
    if (type === 245) return 'json';
    if (type === 16 || type === 255) return 'binary';
    if (MYSQL_BYTES.has(type) && field?.characterSet === 63) return 'binary';
    return 'text';
}

function clickhouseKind(typeName) {
    let type = String(typeName ?? '');
    for (;;) {
        const inner = /^(?:Nullable|LowCardinality)\((.*)\)$/.exec(type);
        if (!inner) break;
        type = inner[1];
    }
    if (/^(U?Int\d+|Float\d+|Decimal)/.test(type)) return 'number';
    if (/^Bool/.test(type)) return 'bool';
    if (/^(Date|DateTime)/.test(type)) return 'time';
    if (/^Array\(/.test(type)) return 'array';
    if (/^(Map|Tuple|JSON|Object|Nested|Variant|Dynamic)/.test(type)) {
        return 'json';
    }
    return 'text';
}

module.exports = {
    convertValue,
    convertRows,
    pgKind,
    mysqlKind,
    clickhouseKind,
};
