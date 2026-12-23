import { useCallback } from 'react';
import { useChartDB } from '@/hooks/use-chartdb';
import { useToast } from '@/components/toast/use-toast';
import { DatabaseType } from '@/lib/domain/database-type';
import {
    desktopBridge,
    type CatalogItem,
    type CatalogRef,
} from '@/lib/desktop/desktop-bridge';
import {
    cleanIpcError,
    type ConnectionProfile,
} from '@/lib/desktop/connection-profiles';
import { loadCatalog } from '@/lib/desktop/query/catalog-store';
import {
    DIAGRAM_TAB,
    activateTab,
    markAutoRun,
    openTab,
} from '@/lib/desktop/query/query-tabs-store';
import {
    qualifiedName,
    quoteIdent,
    selectFirst,
} from '@/lib/desktop/query/sql-ident';
import { queryConnection } from '@/lib/desktop/query/query-connection';
import {
    findTable,
    mergeImportedTable,
} from '@/lib/desktop/query/import-table';
import { loadDatabaseMetadata } from '@/lib/data/import-metadata/metadata-types/database-metadata';
import { filterMetadataByTables } from '@/lib/data/import-metadata/filter-metadata';
import { loadFromDatabaseMetadata } from '@/lib/data/import-metadata/import';

/** 对象树里的一个对象：节点位置加上名字 */
export type TreeObject = CatalogRef & {
    name: string;
    kind: CatalogItem['kind'];
};

// 有模式（schema）这一层、按库分开会话的数据库。
const hasSchemas = (type: DatabaseType) =>
    type === DatabaseType.POSTGRESQL ||
    type === DatabaseType.COCKROACHDB ||
    type === DatabaseType.SQL_SERVER;

export const useObjectActions = (profile: ConnectionProfile) => {
    const {
        databaseType,
        currentDiagram,
        tables,
        relationships,
        addTables,
        addRelationships,
    } = useChartDB();
    const { toast } = useToast();

    // PostgreSQL、SQL Server 连接默认库以外的库，查询标签要记住库名。
    const tabDatabase = useCallback(
        (object: CatalogRef) =>
            hasSchemas(databaseType) &&
            object.database &&
            object.database !== profile.database
                ? object.database
                : undefined,
        [databaseType, profile.database]
    );

    const nameOf = useCallback(
        (object: TreeObject) =>
            qualifiedName(databaseType, object, profile.database),
        [databaseType, profile.database]
    );

    const fail = useCallback(
        (title: string, error: unknown) =>
            toast({
                title,
                description: cleanIpcError(error),
                variant: 'destructive',
            }),
        [toast]
    );

    const queryTop = useCallback(
        (object: TreeObject) => {
            const id = openTab({
                title: object.name,
                connectionId: profile.id,
                database: tabDatabase(object),
                sql: selectFirst(databaseType, nameOf(object), 1000),
            });
            if (id) markAutoRun(id);
        },
        [profile.id, databaseType, tabDatabase, nameOf]
    );

    const browse = useCallback(
        (object: TreeObject) => {
            const id = openTab({
                kind: 'table',
                table: {
                    database: object.database,
                    schema: object.schema,
                    name: object.name,
                },
                connectionId: profile.id,
                database: tabDatabase(object),
                sql: '',
            });
            if (id) markAutoRun(id);
        },
        [profile.id, tabDatabase]
    );

    const showDdl = useCallback(
        async (object: TreeObject) => {
            try {
                const ddl = await desktopBridge!.catalog!.ddl({
                    databaseType,
                    connection: queryConnection(
                        databaseType,
                        profile,
                        object.database
                    ),
                    item: object,
                });
                openTab({
                    title: `${object.name} 的定义`,
                    connectionId: profile.id,
                    database: tabDatabase(object),
                    sql: ddl.endsWith('\n') ? ddl : `${ddl}\n`,
                });
            } catch (error) {
                fail('读取定义失败', error);
            }
        },
        [databaseType, profile, tabDatabase, fail]
    );

    const template = useCallback(
        async (object: TreeObject, mode: 'select' | 'insert') => {
            const entry = await loadCatalog(databaseType, profile, {
                kind: object.kind,
                database: object.database,
                schema: object.schema,
                name: object.name,
            });
            if (entry.status === 'error') {
                fail('读取字段失败', entry.error);
                return;
            }
            const columns = entry.items.filter((i) => i.kind === 'column');
            const names = columns.map((c) => quoteIdent(databaseType, c.name));
            const sql =
                mode === 'select'
                    ? `${selectFirst(databaseType, nameOf(object), 1000, names)}\n`
                    : `INSERT INTO ${nameOf(object)} (\n    ${names.join(',\n    ')}\n) VALUES (\n${columns
                          .map(
                              (c, i) =>
                                  `    NULL${i < columns.length - 1 ? ',' : ''} -- ${c.name}${c.detail ? ` ${c.detail}` : ''}`
                          )
                          .join('\n')}\n);\n`;
            openTab({
                title: `${object.name} ${mode === 'select' ? 'SELECT' : 'INSERT'}`,
                connectionId: profile.id,
                database: tabDatabase(object),
                sql,
            });
        },
        [databaseType, profile, nameOf, tabDatabase, fail]
    );

    // 只能导入连接默认库里的表：读结构的脚本读的是连接的库。
    const canImport = useCallback(
        (object: TreeObject) =>
            (object.kind === 'table' ||
                object.kind === 'view' ||
                object.kind === 'materializedView') &&
            (!object.database ||
                !profile.database ||
                object.database === profile.database),
        [profile.database]
    );

    const importToDiagram = useCallback(
        async (object: TreeObject) => {
            const target = {
                schema: hasSchemas(databaseType)
                    ? object.schema
                    : object.database,
                name: object.name,
            };
            if (findTable(tables, target)) {
                toast({ title: `关系图里已有 ${object.name}` });
                return;
            }
            const loading = toast({ title: `正在读取 ${object.name} 的结构…` });
            try {
                const { importMetadataScripts } =
                    await import('@/lib/data/import-metadata/scripts/scripts');
                const raw = await desktopBridge!.fetchMetadata({
                    databaseType,
                    connection: queryConnection(databaseType, profile),
                    query: importMetadataScripts[databaseType]({
                        databaseEdition: currentDiagram.databaseEdition,
                    }),
                });
                const metadata = loadDatabaseMetadata(raw);
                // 带上外键关联到的表，用来接上和关系图里已有表的关系。
                const related = metadata.fk_info
                    .filter(
                        (fk) =>
                            fk.table === target.name ||
                            fk.reference_table === target.name
                    )
                    .flatMap((fk) => [
                        { schema: fk.schema, table: fk.table },
                        {
                            schema: fk.reference_schema,
                            table: fk.reference_table,
                        },
                    ]);
                const view = object.kind !== 'table';
                const filtered = filterMetadataByTables({
                    metadata,
                    selectedTables: [
                        {
                            schema: target.schema,
                            table: target.name,
                            type: view ? 'view' : 'table',
                        },
                        ...related.map((r) => ({
                            ...r,
                            type: 'table' as const,
                        })),
                    ],
                });
                const imported = await loadFromDatabaseMetadata({
                    databaseType,
                    databaseMetadata: filtered,
                    databaseEdition: currentDiagram.databaseEdition,
                });
                const merged = mergeImportedTable({
                    imported,
                    target,
                    existingTables: tables,
                    existingRelationships: relationships,
                });
                if (!merged) throw new Error('数据库里没有读到这张表');
                const right = tables.reduce(
                    (max, t) => Math.max(max, t.x + (t.width ?? 250)),
                    -150
                );
                await addTables([{ ...merged.table, x: right + 150, y: 0 }]);
                if (merged.relationships.length) {
                    await addRelationships(merged.relationships);
                }
                loading.dismiss();
                toast({
                    title: `已把 ${object.name} 导入关系图`,
                    description: merged.relationships.length
                        ? `同时接上了 ${merged.relationships.length} 条关系`
                        : undefined,
                });
                activateTab(DIAGRAM_TAB);
            } catch (error) {
                loading.dismiss();
                fail('导入失败', error);
            }
        },
        [
            databaseType,
            profile,
            tables,
            relationships,
            currentDiagram.databaseEdition,
            addTables,
            addRelationships,
            toast,
            fail,
        ]
    );

    const copyName = useCallback(
        (object: TreeObject) => {
            navigator.clipboard?.writeText(nameOf(object)).catch(() => {});
        },
        [nameOf]
    );

    const newQuery = useCallback(
        (object?: CatalogRef) => {
            openTab({
                connectionId: profile.id,
                database: object ? tabDatabase(object) : undefined,
            });
        },
        [profile.id, tabDatabase]
    );

    return {
        queryTop,
        browse,
        showDdl,
        template,
        canImport,
        importToDiagram,
        copyName,
        newQuery,
    };
};
