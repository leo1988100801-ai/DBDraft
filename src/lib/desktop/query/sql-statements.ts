import { DatabaseType } from '@/lib/domain/database-type';

// 与主进程 electron/db/sql-split.cjs 的拆分规则一致，另外记下每条语句在原文里的位置，
// 供编辑器找“光标所在的语句”。

export interface StatementRange {
    /** 语句在原文中的起止位置（不含分号，Oracle 的 PL/SQL 块保留结尾分号；去掉首尾空白）。 */
    start: number;
    end: number;
    text: string;
}

const isPgLike = (type: DatabaseType) =>
    type === DatabaseType.POSTGRESQL || type === DatabaseType.COCKROACHDB;
const isMySQLLike = (type: DatabaseType) =>
    type === DatabaseType.MYSQL || type === DatabaseType.MARIADB;
const identChar = /[A-Za-z0-9_$]/;

const skipComment = (sql: string, i: number, type: DatabaseType) => {
    const c = sql[i];
    const d = sql[i + 1];
    if ((c === '-' && d === '-') || (c === '#' && isMySQLLike(type))) {
        const end = sql.indexOf('\n', i);
        return end === -1 ? sql.length : end + 1;
    }
    if (c === '/' && d === '*') {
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
};

const isSqlServer = (type: DatabaseType) => type === DatabaseType.SQL_SERVER;
const isOracle = (type: DatabaseType) => type === DatabaseType.ORACLE;

const Q_CLOSE: Record<string, string> = {
    '[': ']',
    '{': '}',
    '(': ')',
    '<': '>',
};

const skipQuoted = (sql: string, i: number, type: DatabaseType) => {
    const c = sql[i];
    if (
        isOracle(type) &&
        /[qQ]/.test(c) &&
        sql[i + 1] === "'" &&
        !identChar.test(sql[i - 1] ?? '') &&
        i + 2 < sql.length
    ) {
        const open = sql[i + 2];
        const close = Q_CLOSE[open] ?? open;
        const end = sql.indexOf(`${close}'`, i + 3);
        return end === -1 ? sql.length : end + 2;
    }
    if (isPgLike(type) && c === '$' && !identChar.test(sql[i - 1] ?? '')) {
        const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
        if (tag) {
            const end = sql.indexOf(tag[0], i + tag[0].length);
            return end === -1 ? sql.length : end + tag[0].length;
        }
        return -1;
    }
    if (c === '[' && type === DatabaseType.SQLITE) {
        const end = sql.indexOf(']', i + 1);
        return end === -1 ? sql.length : end + 1;
    }
    if (c === '[' && isSqlServer(type)) {
        let j = i + 1;
        while (j < sql.length) {
            if (sql[j] !== ']') j += 1;
            else if (sql[j + 1] === ']') j += 2;
            else return j + 1;
        }
        return sql.length;
    }
    const quotes =
        isPgLike(type) || isSqlServer(type) || isOracle(type) ? `'"` : `'"\``;
    if (!quotes.includes(c)) return -1;
    const backslash =
        c !== '`' &&
        type !== DatabaseType.SQLITE &&
        !isSqlServer(type) &&
        !isOracle(type) &&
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
};

// 去掉注释，字符串和带引号的标识符换成空格，只留下语句结构。
const codeOnly = (sql: string, type: DatabaseType) => {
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
            out += ' ';
            i = quoted;
            continue;
        }
        out += sql[i];
        i += 1;
    }
    return out;
};

const TRIGGER_START = /^\s*CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i;
const MODULE_START =
    /^\s*(?:CREATE\s+(?:OR\s+ALTER\s+)?|ALTER\s+)(?:PROC|PROCEDURE|FUNCTION|TRIGGER|VIEW)\b/i;
const BLOCK_OPEN =
    /\bBEGIN\b(?!\s+(?:TRAN|TRANSACTION|DISTRIBUTED|DIALOG|CONVERSATION)\b)|\bCASE\b/gi;
const BLOCK_CLOSE = /\bEND\b/gi;
const GO_LINE = /^[ \t]*GO(?:[ \t]+\d+)?[ \t]*(?:--[^\n]*)?(?:\r?\n|$)/i;
const SLASH_LINE = /^[ \t]*\/[ \t]*(?:\r?\n|$)/;
const PLSQL_UNIT =
    /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:NON)?EDITIONABLE\s+)?(?:PROCEDURE|FUNCTION|PACKAGE|TRIGGER|TYPE|LIBRARY)\b/i;
const PLSQL_ANONYMOUS = /^\s*(?:DECLARE|BEGIN)\b/i;
const PLSQL_OPEN = /\b(?:BEGIN|CASE)\b/gi;
const PLSQL_CLOSE = /\bEND\b(?!\s+(?:IF|LOOP)\b)/gi;
const isPlsql = (code: string) =>
    PLSQL_UNIT.test(code) || PLSQL_ANONYMOUS.test(code);

// SQLite 触发器体、SQL Server 的存储过程等、Oracle 的 PL/SQL 和 BEGIN ... END 块里的分号不拆。
const insideBlock = (
    sql: string,
    start: number,
    i: number,
    type: DatabaseType
) => {
    if (isOracle(type)) {
        const code = codeOnly(sql.slice(start, i), type);
        if (PLSQL_UNIT.test(code)) return true;
        if (!PLSQL_ANONYMOUS.test(code)) return false;
        const opened = code.match(PLSQL_OPEN)?.length ?? 0;
        return opened === 0 || opened > (code.match(PLSQL_CLOSE)?.length ?? 0);
    }
    if (type === DatabaseType.SQLITE) {
        const body = codeOnly(sql.slice(start, i), type);
        return TRIGGER_START.test(body) && !/\bEND\s*$/i.test(body);
    }
    if (!isSqlServer(type)) return false;
    const code = codeOnly(sql.slice(start, i), type);
    if (MODULE_START.test(code)) return true;
    return (
        (code.match(BLOCK_OPEN)?.length ?? 0) >
        (code.match(BLOCK_CLOSE)?.length ?? 0)
    );
};

// SQL Server 单独一行的 GO、Oracle 单独一行的 / 是语句（批次）的结束符。
const goLineEnd = (sql: string, i: number, type: DatabaseType) => {
    const line = isSqlServer(type)
        ? GO_LINE
        : isOracle(type)
          ? SLASH_LINE
          : null;
    if (!line || (i > 0 && sql[i - 1] !== '\n')) return -1;
    const match = line.exec(sql.slice(i, i + 200));
    return match ? i + match[0].length : -1;
};

export const statementRanges = (
    sql: string,
    type: DatabaseType
): StatementRange[] => {
    const ranges: StatementRange[] = [];
    let start = 0;
    let hasCode = false;
    let i = 0;
    const flush = (end: number) => {
        if (hasCode) {
            const raw = sql.slice(start, end);
            const lead = raw.length - raw.trimStart().length;
            const text = raw.trim();
            ranges.push({
                start: start + lead,
                end: start + lead + text.length,
                text,
            });
        }
        hasCode = false;
    };
    while (i < sql.length) {
        const go = goLineEnd(sql, i, type);
        if (go !== -1) {
            flush(i);
            start = go;
            i = go;
            continue;
        }
        const comment = skipComment(sql, i, type);
        if (comment !== -1) {
            i = comment;
            continue;
        }
        const quoted = skipQuoted(sql, i, type);
        if (quoted !== -1) {
            hasCode = true;
            i = quoted;
            continue;
        }
        if (sql[i] === ';' && !insideBlock(sql, start, i, type)) {
            // PL/SQL 块的结尾分号是语法的一部分。
            const keep =
                isOracle(type) && isPlsql(codeOnly(sql.slice(start, i), type));
            flush(keep ? i + 1 : i);
            start = i + 1;
        } else if (!/\s/.test(sql[i])) {
            hasCode = true;
        }
        i += 1;
    }
    flush(sql.length);
    return ranges;
};

/**
 * 光标所在的语句：光标在语句里，或在它结尾的同一行（如分号后面）时算这一条；
 * 在两条语句之间的其他位置时取下一条，后面没有了取上一条。
 */
export const statementAt = (
    sql: string,
    ranges: StatementRange[],
    offset: number
): StatementRange | undefined => {
    let previous: StatementRange | undefined;
    for (const range of ranges) {
        if (offset >= range.start && offset <= range.end) return range;
        if (range.start > offset) {
            const sameLine =
                previous && !sql.slice(previous.end, offset).includes('\n');
            return sameLine ? previous : range;
        }
        previous = range;
    }
    return previous;
};
