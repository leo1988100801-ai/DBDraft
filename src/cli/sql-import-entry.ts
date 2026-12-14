// 命令行 new --from-ddl 用：单独打包（带全部数据库的 SQL 语法），只在需要时由主进程加载。
import '@/lib/domain/db-table';
import { sqlImportToDiagram } from '@/lib/data/sql-import';
import type { DatabaseType } from '@/lib/domain/database-type';

export const importSql = async ({
    sql,
    databaseType,
}: {
    sql: string;
    databaseType: string;
}) => {
    const diagram = await sqlImportToDiagram({
        sqlContent: sql,
        sourceDatabaseType: databaseType as DatabaseType,
        targetDatabaseType: databaseType as DatabaseType,
    });
    return {
        tables: diagram.tables ?? [],
        relationships: diagram.relationships ?? [],
        dependencies: diagram.dependencies ?? [],
        customTypes: diagram.customTypes ?? [],
    };
};
