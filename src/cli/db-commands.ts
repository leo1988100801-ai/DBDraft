import { tableDetails } from '@/lib/ai/ai-tools';
import { loadFromDatabaseMetadata } from '@/lib/data/import-metadata/import';
import { loadDatabaseMetadata } from '@/lib/data/import-metadata/metadata-types/database-metadata';
import { importMetadataScripts } from '@/lib/data/import-metadata/scripts/scripts';
import { databaseTypeToLabelMap } from '@/lib/databases';
import { DatabaseType } from '@/lib/domain/database-type';
import type { Diagram } from '@/lib/domain/diagram';
import {
    compareSchemas,
    displayFieldType,
    generateMigrationSQL,
    listFieldDiffRows,
    listTableDiffRows,
    summarizeComparison,
    type FieldChangeKind,
} from '@/lib/desktop/schema-compare';
import { CliError } from './args';
import type { CliCommand, CliContext } from './commands';
import { requireConnection } from './project';
import { byteLength, outputPath, str, tableKind, tableName } from './util';

const DIRECT_TYPES = new Set<DatabaseType>([
    DatabaseType.POSTGRESQL,
    DatabaseType.COCKROACHDB,
    DatabaseType.MYSQL,
    DatabaseType.MARIADB,
    DatabaseType.CLICKHOUSE,
]);

const CONN = {
    name: 'conn',
    value: '<连接名>',
    description: '项目里的连接（须在 DBDraft 里勾选过“允许命令行使用”）',
};

const CHANGE_LABEL: Record<FieldChangeKind, string> = {
    type: '类型',
    nullable: '可空',
    default: '默认值',
    comments: '注释',
    primaryKey: '主键',
    unique: '唯一',
};

/** 用项目里的连接读取真实库结构，转换成和关系图同样的结构。 */
const readDatabase = async ({ host, project, options }: CliContext) => {
    const p = project();
    const { diagram } = p.file;
    const databaseType = diagram.databaseType;
    if (!DIRECT_TYPES.has(databaseType)) {
        throw new CliError(
            `${databaseTypeToLabelMap[databaseType]} 项目不支持直接连接数据库`
        );
    }
    const connection = requireConnection(host, p, str(options.conn));
    if (!host.fetchMetadata) throw new CliError('当前环境不能连接数据库');
    const query =
        importMetadataScripts[databaseType]?.({
            databaseEdition: diagram.databaseEdition,
        }) ?? '';
    const raw = await host.fetchMetadata({
        scope: `project-${p.file.id}`,
        connection,
        databaseType,
        query,
    });
    let metadata;
    try {
        metadata = loadDatabaseMetadata(raw);
    } catch {
        throw new CliError('数据库返回的结构信息无法解析');
    }
    const db = await loadFromDatabaseMetadata({
        databaseType,
        databaseMetadata: metadata,
        databaseEdition: diagram.databaseEdition,
    });
    return {
        connection: connection.name,
        database: metadata.database_name || connection.database || undefined,
        design: diagram,
        db,
    };
};

const filterSchema = (db: Diagram, schema: string): Diagram =>
    schema
        ? {
              ...db,
              tables: (db.tables ?? []).filter(
                  (t) => (t.schema ?? '') === schema
              ),
          }
        : db;

export const schema: CliCommand = {
    name: 'schema',
    summary:
        '读取真实库的结构：不写表名时列出全部表，写表名时给出字段、索引和关系',
    project: true,
    args: [
        {
            name: '表名',
            description: '要看完整结构的表，可带模式名；可写多个',
            variadic: true,
        },
    ],
    options: [
        CONN,
        { name: 'schema', value: '<模式>', description: '只列这个模式的表' },
    ],
    output: '不写表名：{ connection, database, tableCount, tables: [{ name, kind, comment, fieldCount }] }；写表名：{ connection, database, tables: [与 table 命令相同], relationships, notFound }',
    examples: [
        'dbdraft schema --conn 测试库 --project 订单.dbm',
        'dbdraft schema orders --conn 测试库',
    ],
    run: async (ctx) => {
        const { connection, database, db } = await readDatabase(ctx);
        const scoped = filterSchema(db, str(ctx.options.schema));
        if (ctx.positionals.length) {
            const { value, count, missing } = tableDetails(
                scoped,
                ctx.positionals
            );
            if (!count) {
                throw new CliError(
                    `库里找不到表：${missing.join('、')}。不写表名可以列出全部表`
                );
            }
            return {
                data: { connection, database, ...value },
                text: value.tables
                    .map((t) =>
                        [
                            `${t.name}${t.comment ? `  ${t.comment}` : ''}`,
                            ...t.fields.map(
                                (f) =>
                                    `  ${f.name}  ${f.type}${f.primaryKey ? '  主键' : ''}${f.nullable ? '' : '  非空'}${f.comment ? `  ${f.comment}` : ''}`
                            ),
                        ].join('\n')
                    )
                    .join('\n\n'),
            };
        }
        const tables = (scoped.tables ?? []).map((t) => ({
            name: tableName(t),
            kind: tableKind(t),
            comment: t.comments || undefined,
            fieldCount: t.fields.length,
        }));
        return {
            data: { connection, database, tableCount: tables.length, tables },
            text: [
                `${connection}${database ? `（${database}）` : ''}：${tables.length} 张表`,
                ...tables.map(
                    (t) =>
                        `${t.name}${t.kind !== 'table' ? `（${t.kind === 'view' ? '视图' : '物化视图'}）` : ''}  ${t.comment ?? ''}  ${t.fieldCount} 个字段`
                ),
            ].join('\n'),
        };
    },
};

export const diff: CliCommand = {
    name: 'diff',
    summary:
        '比较设计与真实库，输出差异和把库改成设计的增量 DDL（只输出，不执行）',
    project: true,
    options: [
        CONN,
        { name: 'ignore-case', description: '表名、字段名忽略大小写' },
        { name: 'ignore-comments', description: '忽略注释差异' },
        { name: 'ignore-defaults', description: '忽略默认值差异' },
        { name: 'ignore-indexes', description: '忽略索引差异' },
        {
            name: 'out',
            value: '<文件.sql>',
            description: '把增量 DDL 写到文件',
        },
        { name: 'force', description: '--out 的文件已存在时覆盖' },
    ],
    output: '{ connection, database, summary: { designOnlyTables, dbOnlyTables, designOnlyFields, dbOnlyFields, changedFields, changedTables }, tables: [{ table, status, designOnlyFields, dbOnlyFields, changedFields: [{ name, changes, design, db }], indexesChanged, commentChanged }], sql, file? }；status 为 changed（两边不同）、designOnly（库里没有）、dbOnly（设计里没有）',
    examples: [
        'dbdraft diff --conn 测试库 --project 订单.dbm',
        'dbdraft diff --conn 测试库 --ignore-comments --out 变更.sql',
    ],
    run: async (ctx) => {
        const file = outputPath(ctx.host, ctx.options);
        const { connection, database, design, db } = await readDatabase(ctx);
        const { options } = ctx;
        const comparison = compareSchemas({
            design,
            db,
            ignoreCase: !!options['ignore-case'],
            ignoreComments: !!options['ignore-comments'],
            ignoreDefaults: !!options['ignore-defaults'],
            ignoreIndexes: !!options['ignore-indexes'],
        });
        const type = design.databaseType;
        const tables = listTableDiffRows(comparison)
            .filter((row) => row.status !== 'same')
            .map((row) => {
                const fields = listFieldDiffRows(row);
                return {
                    table: row.label,
                    status: row.status,
                    ...(row.status === 'changed'
                        ? {
                              designOnlyFields: fields
                                  .filter((f) => f.design && !f.db)
                                  .map((f) => f.name),
                              dbOnlyFields: fields
                                  .filter((f) => f.db && !f.design)
                                  .map((f) => f.name),
                              changedFields: fields
                                  .filter((f) => f.changes.length)
                                  .map((f) => ({
                                      name: f.name,
                                      changes: f.changes.map(
                                          (c) => CHANGE_LABEL[c]
                                      ),
                                      design: displayFieldType(f.design!, type),
                                      db: displayFieldType(f.db!, type),
                                  })),
                              indexesChanged: row.indexesChanged,
                              commentChanged: row.commentChanged,
                          }
                        : {}),
                };
            });
        const sql = generateMigrationSQL(comparison, {
            databaseName: database,
        });
        const summary = summarizeComparison(comparison);
        if (file) ctx.host.writeFile(file, sql);
        const data = {
            connection,
            database,
            summary,
            tables,
            ...(file ? { file, bytes: byteLength(sql) } : { sql }),
        };
        const statusText = {
            changed: '不同',
            designOnly: '库里没有',
            dbOnly: '设计里没有',
        };
        return {
            data,
            text: [
                `设计与 ${connection}${database ? `（${database}）` : ''} 比较：${tables.length ? `${tables.length} 张表有差异` : '没有差异'}`,
                ...tables.map((t) => {
                    const parts =
                        'changedFields' in t
                            ? [
                                  t.designOnlyFields?.length
                                      ? `库里缺字段 ${t.designOnlyFields.join('、')}`
                                      : '',
                                  t.dbOnlyFields?.length
                                      ? `设计里没有字段 ${t.dbOnlyFields.join('、')}`
                                      : '',
                                  ...(t.changedFields ?? []).map(
                                      (f) =>
                                          `${f.name} ${f.changes.join('、')}不同（设计 ${f.design}，库里 ${f.db}）`
                                  ),
                                  t.indexesChanged ? '索引不同' : '',
                                  t.commentChanged ? '表注释不同' : '',
                              ].filter(Boolean)
                            : [];
                    return `  ${t.table}  ${statusText[t.status as keyof typeof statusText]}${parts.length ? `：${parts.join('；')}` : ''}`;
                }),
                '',
                file ? `增量 DDL 已写到 ${file}（没有执行）` : sql,
            ].join('\n'),
        };
    },
};
