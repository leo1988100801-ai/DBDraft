const SQL_LANGUAGE =
    /^language-(sql|pgsql|plpgsql|postgres|postgresql|mysql|mariadb|sqlite|tsql|mssql|plsql|oracle|clickhouse)$/i;
const SQL_START =
    /^\s*(select|with|insert|update|delete|merge|create|alter|drop|truncate|explain|show|describe|set|begin|grant|revoke|optimize)\b/i;

/** Markdown 代码块是不是 SQL：标了 SQL 类语言，或没标语言但以 SQL 关键字开头。 */
export const isSqlBlock = (className: string | undefined, text: string) =>
    className ? SQL_LANGUAGE.test(className) : SQL_START.test(text);
