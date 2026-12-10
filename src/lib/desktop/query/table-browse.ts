import type { DatabaseType } from '@/lib/domain/database-type';
import { qualifiedName, quoteIdent, type ObjectName } from './sql-ident';
import { statementRanges } from './sql-statements';
import type { SortDirection } from './result-format';

// 表数据标签：按 WHERE、ORDER BY 拼出查询语句。只读浏览，执行时连接强制设为只读。

export const browseSql = (
    type: DatabaseType,
    table: ObjectName,
    defaultDatabase: string | undefined,
    where?: string,
    orderBy?: string
) =>
    [
        `SELECT * FROM ${qualifiedName(type, table, defaultDatabase)}`,
        where?.trim() ? `WHERE ${where.trim()}` : '',
        orderBy?.trim() ? `ORDER BY ${orderBy.trim()}` : '',
    ]
        .filter(Boolean)
        .join('\n');

/** 条件有问题时返回提示，否则返回 undefined。 */
export const checkBrowseSql = (type: DatabaseType, sql: string) =>
    statementRanges(sql, type).length > 1
        ? '条件里不能用分号写多条语句'
        : undefined;

export const orderClause = (
    type: DatabaseType,
    column: string,
    direction: SortDirection
) => `${quoteIdent(type, column)} ${direction === 'asc' ? 'ASC' : 'DESC'}`;

/** ORDER BY 正好是“某一列 + 方向”时，返回列名和方向，供列头显示箭头。 */
export const parseOrder = (
    type: DatabaseType,
    orderBy: string | undefined,
    columns: string[]
): { column: string; direction: SortDirection } | undefined => {
    const text = orderBy?.trim();
    if (!text) return undefined;
    for (const column of columns) {
        for (const direction of ['asc', 'desc'] as const) {
            if (text === orderClause(type, column, direction)) {
                return { column, direction };
            }
        }
        if (text === quoteIdent(type, column)) {
            return { column, direction: 'asc' };
        }
    }
    return undefined;
};
