import { DatabaseType } from '@/lib/domain/database-type';

// 生成 SQL 时的标识符：普通名字原样写，带大写、特殊字符或是关键字时加引号。

const RESERVED = new Set(
    `all and any array as asc between both by case cast check collate column constraint create cross current_date
current_time current_timestamp current_user default deferrable desc distinct do else end except false fetch for
foreign from full grant group having in index initially inner insert intersect into is join key lateral leading left
like limit localtime localtimestamp natural not null offset on only or order outer over partition placing primary
range references returning right row rows select session_user set some symmetric table then to trailing true union
unique update user using values when where window with`
        .split(/\s+/)
        .filter(Boolean)
);

const isPg = (type: DatabaseType) =>
    type === DatabaseType.POSTGRESQL || type === DatabaseType.COCKROACHDB;

export const quoteIdent = (type: DatabaseType, name: string): string => {
    // PostgreSQL 不加引号时会转成小写，所以带大写的名字也要加引号；Oracle 正相反，会转成大写。
    const plain = isPg(type)
        ? /^[a-z_][a-z0-9_$]*$/.test(name)
        : type === DatabaseType.ORACLE
          ? /^[A-Z][A-Z0-9_$#]*$/.test(name)
          : /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
    if (plain && !RESERVED.has(name.toLowerCase())) return name;
    if (type === DatabaseType.SQL_SERVER) {
        return `[${name.replace(/]/g, ']]')}]`;
    }
    return isPg(type) ||
        type === DatabaseType.SQLITE ||
        type === DatabaseType.ORACLE
        ? `"${name.replace(/"/g, '""')}"`
        : `\`${name.replace(/`/g, '``')}\``;
};

/** Oracle 不加引号的名字按大写保存；带引号或有特殊字符的原样用。 */
export const oracleName = (name: string): string =>
    /^[A-Za-z][\w$#]*$/.test(name) ? name.toUpperCase() : name;

/** Oracle 对象树第一层是模式，默认是登录用户的模式。 */
export const oracleDefaultSchema = (user?: string): string =>
    oracleName(user ?? '');

export interface ObjectName {
    database?: string;
    schema?: string;
    name: string;
}

/**
 * 表在查询里的写法。PostgreSQL 写“模式.表”（public 省略）；
 * MySQL、ClickHouse 不是连接的默认库时写“库.表”；SQLite 的 main 库省略；
 * SQL Server 总是写模式，不是连接的默认库时写“库.模式.表”；
 * Oracle 对象树的第一层是模式（放在 database 里），总是写“模式.表”。
 */
export const qualifiedName = (
    type: DatabaseType,
    object: ObjectName,
    defaultDatabase?: string
): string => {
    if (type === DatabaseType.ORACLE) {
        return [object.database ?? object.schema, object.name]
            .filter(Boolean)
            .map((part) => quoteIdent(type, part!))
            .join('.');
    }
    if (type === DatabaseType.SQL_SERVER) {
        return [
            object.database && object.database !== defaultDatabase
                ? object.database
                : '',
            object.schema || 'dbo',
            object.name,
        ]
            .filter(Boolean)
            .map((part) => quoteIdent(type, part))
            .join('.');
    }
    const parts = isPg(type)
        ? [object.schema && object.schema !== 'public' ? object.schema : '']
        : [
              object.database &&
              object.database !== defaultDatabase &&
              !(type === DatabaseType.SQLITE && object.database === 'main')
                  ? object.database
                  : '',
          ];
    return [...parts.filter(Boolean), object.name]
        .map((part) => quoteIdent(type, part))
        .join('.');
};

/**
 * 取前 n 行的 SELECT：SQL Server 用 TOP，Oracle 用 FETCH FIRST，其他数据库用 LIMIT。
 * columns 为空时取全部列（*），有列时每列一行。
 */
export const selectFirst = (
    type: DatabaseType,
    from: string,
    n: number,
    columns: string[] = []
): string => {
    const list = columns.length ? `\n    ${columns.join(',\n    ')}\n` : ' * ';
    if (type === DatabaseType.SQL_SERVER) {
        return `SELECT TOP ${n}${list}FROM ${from};`;
    }
    const limit =
        type === DatabaseType.ORACLE
            ? `FETCH FIRST ${n} ROWS ONLY`
            : `LIMIT ${n}`;
    return `SELECT${list}FROM ${from}${columns.length ? '\n' : ' '}${limit};`;
};
