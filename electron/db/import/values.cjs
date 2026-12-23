// 导入时把文件里的文字按列类型检查、转成 SQL 字面量。检查不通过时给出原因，不发给数据库。
const { textLiteral } = require('../table-edit.cjs');

const KIND_RULES = {
    pg: [
        [/^bool/i, 'bool'],
        [
            /^(smallint|integer|bigint|int[248]?|smallserial|serial|bigserial)\b/i,
            'int',
        ],
        [/^(numeric|decimal|real|double precision|float[48]?|money)\b/i, 'num'],
        [/^date$/i, 'date'],
        [/^timestamp/i, 'datetime'],
        [/^time\b/i, 'time'],
    ],
    mysql: [
        [/^(tinyint\(1\)|bit\(1\)|bool|boolean)(?!\w)/i, 'bool'],
        [/^(tinyint|smallint|mediumint|int|integer|bigint|year)\b/i, 'int'],
        [/^(decimal|numeric|float|double|real)\b/i, 'num'],
        [/^date$/i, 'date'],
        [/^(datetime|timestamp)\b/i, 'datetime'],
        [/^time\b/i, 'time'],
    ],
    // SQLite 按声明类型里的关键字决定亲和性；日期按文字存。
    sqlite: [
        [/BOOL/i, 'bool'],
        [/INT/i, 'int'],
        [/REAL|FLOA|DOUB|NUM|DEC/i, 'num'],
    ],
    mssql: [
        [/^bit$/i, 'bool'],
        [/^(tinyint|smallint|int|bigint)$/i, 'int'],
        [/^(decimal|numeric|float|real|money|smallmoney)$/i, 'num'],
        [/^date$/i, 'date'],
        [/^(datetime|datetime2|smalldatetime)$/i, 'datetime'],
        [/^time$/i, 'time'],
    ],
    ora: [
        [/^(NUMBER|FLOAT|BINARY_FLOAT|BINARY_DOUBLE|INTEGER)\b/i, 'num'],
        [/^(DATE|TIMESTAMP)\b/i, 'datetime'],
    ],
    ch: [
        [/^Bool/, 'bool'],
        [/^U?Int\d+$/, 'int'],
        [/^(Float\d+|Decimal)/, 'num'],
        [/^Date(32)?$/, 'date'],
        [/^DateTime/, 'datetime'],
    ],
};

// ClickHouse 的 Nullable(...)、LowCardinality(...) 按里面的类型判断。
const unwrapCh = (type) => {
    let t = String(type ?? '').trim();
    for (;;) {
        const m = /^(Nullable|LowCardinality)\((.*)\)$/.exec(t);
        if (!m) return t;
        t = m[2].trim();
    }
};

/** 列的大类：bool、int、num、date、datetime、time、text。 */
function columnKind(dialect, type) {
    const t = dialect === 'ch' ? unwrapCh(type) : String(type ?? '').trim();
    for (const [re, kind] of KIND_RULES[dialect] ?? []) {
        if (re.test(t)) return kind;
    }
    return 'text';
}

const TRUE_WORDS = new Set(['true', 't', 'yes', 'y', '1', '是', '真', 'on']);
const FALSE_WORDS = new Set(['false', 'f', 'no', 'n', '0', '否', '假', 'off']);
const INT = /^[+-]?\d+$/;
const INT_POINT_ZERO = /^([+-]?\d+)\.0+$/;
const NUM = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const GROUPED = /^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/;
const SCIENTIFIC_INT = /^[+-]?\d(\.\d+)?[eE]\+?\d+$/;
const DATE_TIME =
    /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i;
const CN_DATE = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/;
const TIME = /^(\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?$/;

const pad = (n) => String(n).padStart(2, '0');

function parseDateTime(text) {
    const cn = CN_DATE.exec(text);
    const m = cn ? [text, cn[1], cn[2], cn[3]] : DATE_TIME.exec(text);
    if (!m) return null;
    const [, y, mo, d, h = '0', mi = '0', s = '0', frac = '', zone = ''] = m;
    const year = Number(y);
    const month = Number(mo);
    const day = Number(d);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
        check.getUTCFullYear() !== year ||
        check.getUTCMonth() !== month - 1 ||
        check.getUTCDate() !== day ||
        Number(h) > 23 ||
        Number(mi) > 59 ||
        Number(s) > 59
    ) {
        return null;
    }
    return {
        date: `${y}-${pad(month)}-${pad(day)}`,
        time: `${pad(h)}:${mi}:${pad(s)}${frac}`,
        midnight:
            Number(h) === 0 &&
            Number(mi) === 0 &&
            Number(s) === 0 &&
            !Number(frac || 0),
        zone: zone.toUpperCase(),
    };
}

/**
 * 一个值转成字面量。返回 { sql } 或 { error }。
 * emptyAsNull 为真时空文字写成 NULL；非文字列的空值总是 NULL。
 */
function convertValue(dialect, column, raw, options) {
    const result = toLiteral(dialect, column, raw, options);
    // ClickHouse 默认把非 Nullable 列的 NULL 写成默认值。
    if (result.sql === 'NULL' && column.notNull && dialect !== 'ch') {
        return { error: '不能为空' };
    }
    return result;
}

function toLiteral(
    dialect,
    column,
    raw,
    { emptyAsNull = true, noBackslashEscapes } = {}
) {
    const kind = column.kind ?? columnKind(dialect, column.type);
    const text = raw === null || raw === undefined ? '' : String(raw);
    const trimmed = text.trim();
    if (kind === 'text') {
        if (text === '' && emptyAsNull) return { sql: 'NULL' };
        if (dialect === 'ch') {
            return {
                sql: `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`,
            };
        }
        return { sql: textLiteral(dialect, text, { noBackslashEscapes }) };
    }
    if (trimmed === '') return { sql: 'NULL' };
    switch (kind) {
        case 'bool': {
            const word = trimmed.toLowerCase();
            const value = TRUE_WORDS.has(word)
                ? true
                : FALSE_WORDS.has(word)
                  ? false
                  : null;
            if (value === null)
                return {
                    error: `“${trimmed}”不是布尔值（可用 true/false、1/0、是/否）`,
                };
            if (dialect === 'pg') return { sql: value ? 'TRUE' : 'FALSE' };
            if (dialect === 'ch') return { sql: value ? 'true' : 'false' };
            return { sql: value ? '1' : '0' };
        }
        case 'int': {
            if (INT.test(trimmed)) return { sql: trimmed.replace(/^\+/, '') };
            const point = INT_POINT_ZERO.exec(trimmed);
            if (point) return { sql: point[1].replace(/^\+/, '') };
            if (GROUPED.test(trimmed) && !trimmed.includes('.')) {
                return { sql: trimmed.replace(/[+,]/g, '') };
            }
            if (SCIENTIFIC_INT.test(trimmed)) {
                return {
                    error: `“${trimmed}”是科学计数法，数字太长时 Excel 已丢失精度，请把这一列设成文本格式后重新导出`,
                };
            }
            return { error: `“${trimmed}”不是整数` };
        }
        case 'num': {
            if (NUM.test(trimmed)) return { sql: trimmed.replace(/^\+/, '') };
            if (GROUPED.test(trimmed))
                return { sql: trimmed.replace(/[+,]/g, '') };
            return { error: `“${trimmed}”不是数字` };
        }
        case 'time': {
            const m = TIME.exec(trimmed);
            if (
                !m ||
                Number(m[1]) > 23 ||
                Number(m[2]) > 59 ||
                Number(m[3] ?? 0) > 59
            ) {
                return { error: `“${trimmed}”不是时间（如 13:45:00）` };
            }
            const value = `${pad(m[1])}:${m[2]}:${pad(m[3] ?? 0)}${m[4] ?? ''}`;
            return {
                sql: textLiteral(dialect === 'ch' ? 'sqlite' : dialect, value),
            };
        }
        case 'date':
        case 'datetime': {
            const parsed = parseDateTime(trimmed);
            if (!parsed)
                return {
                    error: `“${trimmed}”不是日期（如 2024-01-05 或 2024-01-05 13:45:00）`,
                };
            if (parsed.zone && dialect !== 'pg') {
                return {
                    error: `“${trimmed}”带时区，只有 PostgreSQL 能导入带时区的时间`,
                };
            }
            if (kind === 'date') {
                if (!parsed.midnight)
                    return { error: `“${trimmed}”带时间，这一列只能是日期` };
                if (dialect === 'ora') return { sql: `DATE '${parsed.date}'` };
                if (dialect === 'mssql')
                    return { sql: `'${parsed.date.replace(/-/g, '')}'` };
                return { sql: `'${parsed.date}'` };
            }
            if (dialect === 'ora')
                return { sql: `TIMESTAMP '${parsed.date} ${parsed.time}'` };
            if (dialect === 'mssql')
                return { sql: `'${parsed.date}T${parsed.time}'` };
            return {
                sql: `'${parsed.date} ${parsed.time}${parsed.zone === 'Z' ? '+00' : parsed.zone}'`,
            };
        }
        default:
            return { sql: textLiteral(dialect, text, { noBackslashEscapes }) };
    }
}

module.exports = { columnKind, convertValue, parseDateTime };
