// 导出时把一个值写成各种格式。值可能来自驱动（二进制是 Uint8Array，日期、大数字是文字），
// 也可能来自界面已读取的结果（已转换过，二进制只有预览文字）。

const isBytes = (value) => value instanceof Uint8Array;
const hex = (bytes) =>
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString('hex');

// 对象、数组里的值也要能写成 JSON：二进制写 0x 十六进制，大整数写文字。
function normalize(value) {
    if (value === null || value === undefined) return null;
    if (isBytes(value)) return `0x${hex(value)}`;
    if (typeof value === 'bigint') return value.toString();
    if (value instanceof Date) {
        return Number.isNaN(value.getTime())
            ? String(value)
            : value.toISOString();
    }
    if (Array.isArray(value)) return value.map(normalize);
    if (typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value).map(([k, v]) => [k, normalize(v)])
        );
    }
    return value;
}

/** 写成一段文字：对象和数组写 JSON。 */
function plainText(value) {
    const v = normalize(value);
    if (v === null) return '';
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

const NUMBER_TEXT = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const MAX_EXACT_DIGITS = 15;

// 有效数字不超过 15 位的数字文字，转成数字不会丢精度。
function exactNumber(text) {
    if (!NUMBER_TEXT.test(text)) return false;
    const digits = text
        .replace(/^-/, '')
        .replace(/[eE].*$/, '')
        .replace('.', '')
        .replace(/^0+/, '');
    return digits.length <= MAX_EXACT_DIGITS;
}

/** 数字列的值能不能按数字写（不丢精度）；能时返回数字。 */
function asNumber(value, kind) {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : undefined;
    }
    if (kind === 'number' && typeof value === 'string' && exactNumber(value)) {
        return Number(value);
    }
    return undefined;
}

// ---------- CSV ----------

/** CSV 的一格。空字符串写成 ""，和空值（按设置写空或 NULL）区分开。 */
function csvCell(value, { delimiter = ',', nullText = '' } = {}) {
    if (value === null || value === undefined) return nullText;
    const text = plainText(value);
    if (text === '') return '""';
    const needQuote =
        text.includes(delimiter) ||
        /["\r\n]/.test(text) ||
        (nullText !== '' && text === nullText);
    return needQuote ? `"${text.replace(/"/g, '""')}"` : text;
}

const csvLine = (values, options) =>
    `${values.map((v) => csvCell(v, options)).join(options?.delimiter ?? ',')}\r\n`;

// ---------- JSON ----------

/** JSON 里的值：精度够的数字写数字，否则写文字；JSON 列的文字解析成对象。 */
function jsonValue(value, kind) {
    if (value === null || value === undefined) return null;
    const number = asNumber(value, kind);
    if (number !== undefined) return number;
    if (kind === 'json' && typeof value === 'string') {
        try {
            return JSON.parse(value);
        } catch {
            return value;
        }
    }
    return normalize(value);
}

/** 重名的列加上序号，JSON 对象的键不重复。 */
function uniqueNames(columns) {
    const seen = new Map();
    return columns.map((c) => {
        const count = (seen.get(c.name) ?? 0) + 1;
        seen.set(c.name, count);
        return count === 1 ? c.name : `${c.name}_${count}`;
    });
}

// ---------- Markdown ----------

function markdownCell(value) {
    if (value === null || value === undefined) return 'NULL';
    return plainText(value)
        .replace(/\\/g, '\\\\')
        .replace(/\|/g, '\\|')
        .replace(/\r?\n/g, '<br>');
}

const markdownHeader = (columns) =>
    `| ${columns.map((c) => markdownCell(c.name)).join(' | ')} |\n` +
    `| ${columns.map((c) => (c.kind === 'number' ? '---:' : '---')).join(' | ')} |\n`;

const markdownLine = (values) =>
    `| ${values.map(markdownCell).join(' | ')} |\n`;

// ---------- INSERT 语句 ----------

const isPgLike = (type) => type === 'postgresql' || type === 'cockroachdb';

function quoteIdent(name, databaseType) {
    if (databaseType === 'sql_server') {
        return `[${String(name).replace(/]/g, ']]')}]`;
    }
    return isPgLike(databaseType) ||
        databaseType === 'sqlite' ||
        databaseType === 'oracle'
        ? `"${String(name).replace(/"/g, '""')}"`
        : `\`${String(name).replace(/`/g, '``')}\``;
}

/** 用户填的表名：已经带引号的原样用，否则按点分开各自加引号。 */
function qualifiedTable(input, databaseType) {
    const text = String(input ?? '').trim();
    if (!text) throw new Error('请填写 INSERT 语句的表名');
    if (/["`[]/.test(text)) return text;
    return text
        .split('.')
        .map((part) => quoteIdent(part.trim(), databaseType))
        .join('.');
}

const escapeBreaks = (text) => text.replace(/\r/g, '\\r').replace(/\n/g, '\\n');

function quoteString(text, databaseType) {
    // 换行写成转义，文件被编辑器或 git 统一换行符后内容也不变。
    // PostgreSQL 普通字符串里反斜杠不转义，含换行时改用 E'...'；
    // MySQL、ClickHouse 的字符串里反斜杠是转义符。
    if (isPgLike(databaseType)) {
        return /[\r\n]/.test(text)
            ? `E'${escapeBreaks(text.replace(/\\/g, '\\\\').replace(/'/g, "''"))}'`
            : `'${text.replace(/'/g, "''")}'`;
    }
    // SQLite、Oracle 没有转义符，换行原样写在字符串里。
    if (databaseType === 'sqlite' || databaseType === 'oracle') {
        return `'${text.replace(/'/g, "''")}'`;
    }
    // SQL Server 同样没有转义符，用 N'...' 保留中文。
    if (databaseType === 'sql_server') return `N'${text.replace(/'/g, "''")}'`;
    return `'${escapeBreaks(text.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\0/g, '\\0'))}'`;
}

// PostgreSQL 数组的文字写法：{1,"a b",NULL,{2,3}}。
function pgArrayText(array) {
    const item = (v) => {
        if (v === null || v === undefined) return 'NULL';
        if (Array.isArray(v)) return pgArrayText(v);
        const text = plainText(v);
        return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    };
    return `{${array.map(item).join(',')}}`;
}

/** 一个值在 INSERT 语句里的写法。 */
function sqlLiteral(value, kind, databaseType) {
    if (value === null || value === undefined) return 'NULL';
    const ch = databaseType === 'clickhouse';
    const ms = databaseType === 'sql_server';
    const ora = databaseType === 'oracle';
    if (isBytes(value)) {
        if (isPgLike(databaseType)) return `'\\x${hex(value)}'`;
        if (ms) return `0x${hex(value)}`;
        if (ora) return `HEXTORAW('${hex(value)}')`;
        return ch ? `unhex('${hex(value)}')` : `X'${hex(value)}'`;
    }
    if (typeof value === 'boolean') {
        if (ch) return value ? 'true' : 'false';
        if (ms || ora) return value ? '1' : '0';
        return value ? 'TRUE' : 'FALSE';
    }
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'number') {
        return Number.isFinite(value)
            ? String(value)
            : quoteString(String(value), databaseType);
    }
    if (
        typeof value === 'string' &&
        kind === 'number' &&
        NUMBER_TEXT.test(value)
    ) {
        return value;
    }
    if (Array.isArray(value)) {
        if (isPgLike(databaseType)) {
            return quoteString(pgArrayText(value), databaseType);
        }
        if (ch) {
            return `[${value.map((v) => sqlLiteral(v, undefined, databaseType)).join(', ')}]`;
        }
    }
    return quoteString(plainText(value), databaseType);
}

/** 一条多行的 INSERT 语句。 */
function insertStatement(table, columns, rows, databaseType) {
    const names = columns
        .map((c) => quoteIdent(c.name, databaseType))
        .join(', ');
    const tuples = rows.map(
        (row) =>
            `(${row.map((v, i) => sqlLiteral(v, columns[i]?.kind, databaseType)).join(', ')})`
    );
    // Oracle 23ai 之前不支持一条 INSERT 写多行，每行一条。
    if (databaseType === 'oracle') {
        return tuples
            .map((t) => `INSERT INTO ${table} (${names}) VALUES ${t};\n`)
            .join('');
    }
    return `INSERT INTO ${table} (${names}) VALUES\n${tuples.join(',\n')};\n`;
}

/** 界面传来的二进制只有前 64 字节的预览，导出不完整。 */
const isBinaryPreview = (value) =>
    typeof value === 'string' && /^0x[0-9a-f]*…（共 \d+ 字节）$/.test(value);

module.exports = {
    normalize,
    plainText,
    asNumber,
    csvCell,
    csvLine,
    jsonValue,
    uniqueNames,
    markdownCell,
    markdownHeader,
    markdownLine,
    quoteIdent,
    qualifiedTable,
    sqlLiteral,
    insertStatement,
    isBinaryPreview,
};
