import {
    clickhouse,
    formatDialect,
    mariadb,
    mysql,
    postgresql,
    sql,
    sqlite,
    transactsql,
    plsql,
    type DialectOptions,
    type FormatOptionsWithDialect,
} from 'sql-formatter';
import { DatabaseType } from '@/lib/domain/database-type';

const dialects: Partial<Record<DatabaseType, DialectOptions>> = {
    [DatabaseType.POSTGRESQL]: postgresql,
    [DatabaseType.COCKROACHDB]: postgresql,
    [DatabaseType.MYSQL]: mysql,
    [DatabaseType.MARIADB]: mariadb,
    [DatabaseType.CLICKHOUSE]: clickhouse,
    [DatabaseType.SQLITE]: sqlite,
    [DatabaseType.SQL_SERVER]: transactsql,
    [DatabaseType.ORACLE]: plsql,
};

const isPgLike = (type: DatabaseType) =>
    type === DatabaseType.POSTGRESQL || type === DatabaseType.COCKROACHDB;

// ClickHouse 的标识符和函数名区分大小写，不改关键字大小写。
const caseSensitive = (type: DatabaseType) => type === DatabaseType.CLICKHOUSE;

// 两边都是这类字符时，中间的空白不能去掉（“a b”和“ab”、“l. from”和“l.from”含义不同）。
const glued = /[\p{L}\p{N}_$.]/u;

/**
 * 引号外的空白只在会把前后连在一起时记成一个空格，其余去掉（大小写不敏感的方言再统一成小写），
 * 引号内原样保留。格式化前后这个结果应当相同，不同说明格式化器丢了或改了内容。
 */
export const sqlFingerprint = (text: string, type: DatabaseType) => {
    const quotes = isPgLike(type) ? `'"` : `'"\``;
    let out = '';
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        if (/\s/.test(c)) {
            let j = i;
            while (j < text.length && /\s/.test(text[j])) j += 1;
            if (
                glued.test(out[out.length - 1] ?? '') &&
                glued.test(text[j] ?? '')
            ) {
                out += ' ';
            }
            i = j;
        } else if (quotes.includes(c)) {
            let j = i + 1;
            while (j < text.length) {
                if (text[j] === '\\' && c !== '`') j += 2;
                else if (text[j] === c && text[j + 1] === c) j += 2;
                else if (text[j] === c) break;
                else j += 1;
            }
            out += text.slice(i, j + 1);
            i = j + 1;
        } else {
            out += caseSensitive(type) ? c : c.toLowerCase();
            i += 1;
        }
    }
    return out;
};

export class FormatError extends Error {}

export const formatSql = (text: string, type: DatabaseType): string => {
    const options: FormatOptionsWithDialect = {
        dialect: dialects[type] ?? sql,
        tabWidth: 4,
        keywordCase: caseSensitive(type) ? 'preserve' : 'upper',
        linesBetweenQueries: 1,
        ...(isPgLike(type) ? { paramTypes: { numbered: ['$'] } } : {}),
    };
    let formatted: string;
    try {
        formatted = formatDialect(text, options);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new FormatError(
            `无法格式化：${message.split('\n')[0].slice(0, 200)}`
        );
    }
    if (sqlFingerprint(formatted, type) !== sqlFingerprint(text, type)) {
        throw new FormatError(
            '格式化结果可能改变 SQL 的含义，已放弃。可以只选中一部分再格式化。'
        );
    }
    return formatted;
};
