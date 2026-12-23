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
    // Oracle 的 q'[...]'、nq'{...}'：引号里第一个字符是定界符，括号类的用对应的右括号收尾。
    if (
        type === 'oracle' &&
        /[qQ]/.test(c) &&
        sql[i + 1] === "'" &&
        !identChar.test(sql[i - 1] ?? '') &&
        i + 2 < sql.length
    ) {
        const open = sql[i + 2];
        const close = { '[': ']', '{': '}', '(': ')', '<': '>' }[open] ?? open;
        const end = sql.indexOf(`${close}'`, i + 3);
        return end === -1 ? sql.length : end + 2;
    }
    if (type === 'sql_server' && c === '[') {
        let j = i + 1;
        while (j < sql.length) {
            if (sql[j] !== ']') j += 1;
            else if (sql[j + 1] === ']') j += 2;
            else return j + 1;
        }
        return sql.length;
    }
    const quotes =
        isPgLike(type) || type === 'sql_server' || type === 'oracle'
            ? `'"`
            : `'"\``;
    if (!quotes.includes(c)) return -1;
    // PostgreSQL 只有 E'...' 里反斜杠是转义符；MySQL、ClickHouse 的字符串都认反斜杠；
    // SQLite、SQL Server、Oracle 不认反斜杠。
    const backslash =
        c !== '`' &&
        type !== 'sqlite' &&
        type !== 'sql_server' &&
        type !== 'oracle' &&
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
// SQL Server 的存储过程、函数、触发器、视图一直到批次结尾（GO）；
// BEGIN ... END、CASE ... END 里的分号也不拆。BEGIN TRAN 等不是块。
const MODULE_START =
    /^\s*(?:CREATE\s+(?:OR\s+ALTER\s+)?|ALTER\s+)(?:PROC|PROCEDURE|FUNCTION|TRIGGER|VIEW)\b/i;
const BLOCK_OPEN =
    /\bBEGIN\b(?!\s+(?:TRAN|TRANSACTION|DISTRIBUTED|DIALOG|CONVERSATION)\b)|\bCASE\b/gi;
const BLOCK_CLOSE = /\bEND\b/gi;
// Oracle 的 PL/SQL：存储过程、函数、包、触发器、类型一直到单独一行的 /；
// 匿名块（DECLARE、BEGIN 开头）也可以不写 /，BEGIN 和 END 配平后的分号结束。
const PLSQL_UNIT =
    /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:NON)?EDITIONABLE\s+)?(?:PROCEDURE|FUNCTION|PACKAGE|TRIGGER|TYPE|LIBRARY)\b/i;
const PLSQL_ANONYMOUS = /^\s*(?:DECLARE|BEGIN)\b/i;
const PLSQL_OPEN = /\b(?:BEGIN|CASE)\b/gi;
const PLSQL_CLOSE = /\bEND\b(?!\s+(?:IF|LOOP)\b)/gi;
function isPlsql(code) {
    return PLSQL_UNIT.test(code) || PLSQL_ANONYMOUS.test(code);
}
function insideBlock(text, start, i, type) {
    if (type === 'oracle') {
        const code = stripComments(text.slice(start, i), type, true);
        if (PLSQL_UNIT.test(code)) return true;
        if (!PLSQL_ANONYMOUS.test(code)) return false;
        const opened = code.match(PLSQL_OPEN)?.length ?? 0;
        return opened === 0 || opened > (code.match(PLSQL_CLOSE)?.length ?? 0);
    }
    if (type === 'sqlite') {
        const body = stripComments(text.slice(start, i), type);
        return TRIGGER_START.test(body) && !/\bEND\s*$/i.test(body);
    }
    if (type !== 'sql_server') return false;
    const code = stripComments(text.slice(start, i), type, true);
    if (MODULE_START.test(code)) return true;
    const opened = code.match(BLOCK_OPEN)?.length ?? 0;
    return opened > (code.match(BLOCK_CLOSE)?.length ?? 0);
}

// SQL Server 客户端的批次分隔符：单独一行的 GO（可带重复次数和行尾注释）。
const GO_LINE = /^[ \t]*GO(?:[ \t]+\d+)?[ \t]*(?:--[^\n]*)?(?:\r?\n|$)/i;
// Oracle 客户端（SQL*Plus、SQL Developer）的结束符：单独一行的 /。
const SLASH_LINE = /^[ \t]*\/[ \t]*(?:\r?\n|$)/;
function goLineEnd(text, i, type) {
    const line = { sql_server: GO_LINE, oracle: SLASH_LINE }[type];
    if (!line || (i > 0 && text[i - 1] !== '\n')) return -1;
    const match = line.exec(text.slice(i, i + 200));
    return match ? i + match[0].length : -1;
}

function stripComments(sql, type, blankQuoted = false) {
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
            out += blankQuoted ? ' ' : sql.slice(i, quoted);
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
        const go = goLineEnd(text, i, type);
        if (go !== -1) {
            flush(i);
            start = go;
            i = go;
            continue;
        }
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
        if (text[i] === ';' && !insideBlock(text, start, i, type)) {
            // PL/SQL 块的结尾分号是语法的一部分，SQL 语句的分号要去掉。
            const keep =
                type === 'oracle' &&
                isPlsql(stripComments(text.slice(start, i), type, true));
            flush(keep ? i + 1 : i);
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

module.exports = {
    splitStatements,
    firstKeyword,
    skipComment,
    skipQuoted,
    isPlsql,
};
