// 按分号拆分 SQL 脚本，跳过字符串、带引号的标识符、注释，以及 PostgreSQL 的 $标记$ 函数体。
// 只看词法，不解析语法；MySQL 客户端的 DELIMITER 指令不支持。

const isPgLike = (type) => type === 'postgresql' || type === 'cockroachdb';
const isMySQLLike = (type) => type === 'mysql' || type === 'mariadb';
const identChar = /[A-Za-z0-9_$]/;

// 返回从 i 开始的注释结束位置；不是注释时返回 -1。
function skipComment(sql, i, type) {
    const c = sql[i];
    const d = sql[i + 1];
    const lineComment =
        (c === '-' && d === '-') || (c === '#' && isMySQLLike(type));
    if (lineComment) {
        const end = sql.indexOf('\n', i);
        return end === -1 ? sql.length : end + 1;
    }
    if (c === '/' && d === '*') {
        // PostgreSQL 的块注释可以嵌套，其他数据库遇到第一个 */ 就结束。
        let depth = 1;
        let j = i + 2;
        while (j < sql.length && depth > 0) {
            if (isPgLike(type) && sql[j] === '/' && sql[j + 1] === '*') {
                depth += 1;
                j += 2;
            } else if (sql[j] === '*' && sql[j + 1] === '/') {
                depth -= 1;
                j += 2;
            } else {
                j += 1;
            }
        }
        return j;
    }
    return -1;
}

// 返回从 i 开始的字符串、带引号标识符或 $标记$ 块的结束位置；不是时返回 -1。
function skipQuoted(sql, i, type) {
    const c = sql[i];
    if (isPgLike(type) && c === '$' && !identChar.test(sql[i - 1] ?? '')) {
        const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
        if (tag) {
            const end = sql.indexOf(tag[0], i + tag[0].length);
            return end === -1 ? sql.length : end + tag[0].length;
        }
        return -1;
    }
    if (type === 'sqlite' && c === '[') {
        const end = sql.indexOf(']', i + 1);
        return end === -1 ? sql.length : end + 1;
    }
    const quotes = isPgLike(type) ? `'"` : `'"\``;
    if (!quotes.includes(c)) return -1;
    // PostgreSQL 只有 E'...' 里反斜杠是转义符；MySQL、ClickHouse 的字符串都认反斜杠；
    // SQLite 不认反斜杠。
    const backslash =
        c !== '`' &&
        type !== 'sqlite' &&
        (!isPgLike(type) ||
            (c === "'" &&
                /[Ee]/.test(sql[i - 1] ?? '') &&
                !identChar.test(sql[i - 2] ?? '')));
    let j = i + 1;
    while (j < sql.length) {
        if (backslash && sql[j] === '\\') {
            j += 2;
        } else if (sql[j] === c) {
            if (sql[j + 1] === c) {
                j += 2;
            } else {
                return j + 1;
            }
        } else {
            j += 1;
        }
    }
    return sql.length;
}

// SQLite 触发器体 BEGIN ... END 里的分号不是语句结尾，要到 END 之后才算。
const TRIGGER_START = /^\s*CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i;
function insideTrigger(text, start, i, type) {
    if (type !== 'sqlite') return false;
    const body = stripComments(text.slice(start, i), type);
    return TRIGGER_START.test(body) && !/\bEND\s*$/i.test(body);
}

function stripComments(sql, type) {
    let out = '';
    let i = 0;
    while (i < sql.length) {
        const comment = skipComment(sql, i, type);
        if (comment !== -1) {
            out += ' ';
            i = comment;
            continue;
        }
        const quoted = skipQuoted(sql, i, type);
        if (quoted !== -1) {
            out += sql.slice(i, quoted);
            i = quoted;
            continue;
        }
        out += sql[i];
        i += 1;
    }
    return out;
}

function splitStatements(sql, type) {
    const text = String(sql ?? '');
    const statements = [];
    let start = 0;
    let hasCode = false;
    let i = 0;
    const flush = (end) => {
        if (hasCode) statements.push(text.slice(start, end).trim());
        hasCode = false;
    };
    while (i < text.length) {
        const comment = skipComment(text, i, type);
        if (comment !== -1) {
            i = comment;
            continue;
        }
        const quoted = skipQuoted(text, i, type);
        if (quoted !== -1) {
            hasCode = true;
            i = quoted;
            continue;
        }
        if (text[i] === ';' && !insideTrigger(text, start, i, type)) {
            flush(i);
            start = i + 1;
        } else if (!/\s/.test(text[i])) {
            hasCode = true;
        }
        i += 1;
    }
    flush(text.length);
    return statements;
}

// 语句的第一个关键字（大写），跳过开头的注释、空白和左括号。
function firstKeyword(sql, type) {
    const text = String(sql ?? '');
    let i = 0;
    while (i < text.length) {
        const comment = skipComment(text, i, type);
        if (comment !== -1) {
            i = comment;
        } else if (/[\s(]/.test(text[i])) {
            i += 1;
        } else {
            break;
        }
    }
    const word = /^[A-Za-z_]+/.exec(text.slice(i));
    return word ? word[0].toUpperCase() : '';
}

module.exports = { splitStatements, firstKeyword, skipComment, skipQuoted };
