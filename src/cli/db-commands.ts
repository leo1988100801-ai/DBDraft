import { tableDetails } from '@/lib/ai/ai-tools';
import { countFullScans, planToText } from '@/lib/ai/plan-text';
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
import type { ProjectConnection } from '@/lib/desktop/project/project-file';
import { CliError, EXIT } from './args';
import type { CliCommand, CliContext } from './commands';
import type { CliHost } from './host';
import { requireConnection } from './project';
import { byteLength, outputPath, str, tableKind, tableName } from './util';

export const DIRECT_TYPES = new Set<DatabaseType>([
    DatabaseType.POSTGRESQL,
    DatabaseType.COCKROACHDB,
    DatabaseType.MYSQL,
    DatabaseType.MARIADB,
    DatabaseType.CLICKHOUSE,
    DatabaseType.SQLITE,
    DatabaseType.SQL_SERVER,
    DatabaseType.ORACLE,
]);

export const CONN = {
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

const directProject = ({ host, project, options }: CliContext) => {
    const p = project();
    const databaseType = p.file.diagram.databaseType;
    if (!DIRECT_TYPES.has(databaseType)) {
        throw new CliError(
            `${databaseTypeToLabelMap[databaseType]} 项目不支持直接连接数据库`
        );
    }
    const connection = requireConnection(host, p, str(options.conn));
    return { p, databaseType, connection };
};

/** 执行读结构脚本，把真实库结构转换成和关系图同样的结构。 */
export const readDatabaseSchema = async ({
    host,
    databaseType,
    databaseEdition,
    scope,
    connection,
}: {
    host: CliHost;
    databaseType: DatabaseType;
    databaseEdition?: Diagram['databaseEdition'];
    scope: string;
    connection: ProjectConnection;
}) => {
    if (!host.fetchMetadata) throw new CliError('当前环境不能连接数据库');
    const script =
        importMetadataScripts[databaseType]?.({ databaseEdition }) ?? '';
    const raw = await host.fetchMetadata({
        scope,
        connection,
        databaseType,
        query: script,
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
        databaseEdition,
    });
    return {
        database: metadata.database_name || connection.database || undefined,
        db,
    };
};

/** 用项目里的连接读取真实库结构。 */
const readDatabase = async (ctx: CliContext) => {
    const { p, databaseType, connection } = directProject(ctx);
    const { diagram } = p.file;
    const { database, db } = await readDatabaseSchema({
        host: ctx.host,
        databaseType,
        databaseEdition: diagram.databaseEdition,
        scope: `project-${p.file.id}`,
        connection,
    });
    return { connection: connection.name, database, design: diagram, db };
};

const QUERY_LIMIT = 1000;
const MAX_QUERY_LIMIT = 50000;

/** 按 --out 的扩展名决定导出格式。 */
const EXPORT_FORMATS: Record<
    string,
    { format: string; options?: Record<string, unknown> }
> = {
    '.csv': { format: 'csv' },
    '.xlsx': { format: 'xlsx' },
    '.json': { format: 'json' },
    '.jsonl': { format: 'json', options: { style: 'lines' } },
    '.md': { format: 'markdown' },
    '.sql': { format: 'sql' },
};

const exportFormatOf = (file: string) => {
    const ext = file.slice(file.lastIndexOf('.')).toLowerCase();
    const found = file.includes('.') ? EXPORT_FORMATS[ext] : undefined;
    if (!found) {
        throw new CliError(
            `--out 的文件扩展名决定导出格式，可用：${Object.keys(EXPORT_FORMATS).join('、')}`,
            EXIT.USAGE
        );
    }
    return found;
};

const parseLimit = (value: string | true | undefined) => {
    if (value === undefined) return QUERY_LIMIT;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1) {
        throw new CliError('--limit 要写正整数', EXIT.USAGE);
    }
    if (n > MAX_QUERY_LIMIT) {
        throw new CliError(
            `--limit 最多 ${MAX_QUERY_LIMIT} 行；要拿全部结果请用 --out 导出到文件`,
            EXIT.USAGE
        );
    }
    return n;
};

const cellText = (value: unknown) =>
    value === null || value === undefined
        ? 'NULL'
        : typeof value === 'object'
          ? JSON.stringify(value)
          : String(value);

// 中日韩文字在终端里占两格。
const displayWidth = (text: string) => {
    let width = 0;
    for (const ch of text) {
        width +=
            /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(
                ch
            )
                ? 2
                : 1;
    }
    return width;
};

const MAX_CELL_WIDTH = 40;

const clip = (text: string) => {
    const flat = text.replace(/\s+/g, ' ');
    if (displayWidth(flat) <= MAX_CELL_WIDTH) return flat;
    let out = '';
    for (const ch of flat) {
        if (displayWidth(out + ch) > MAX_CELL_WIDTH - 1) break;
        out += ch;
    }
    return `${out}…`;
};

const textTable = (names: string[], rows: unknown[][]) => {
    const cells = rows.map((row) => row.map((v) => clip(cellText(v))));
    const widths = names.map((name, i) =>
        Math.max(
            displayWidth(name),
            ...cells.map((row) => displayWidth(row[i] ?? ''))
        )
    );
    const line = (values: string[]) =>
        values
            .map((v, i) => v + ' '.repeat(widths[i] - displayWidth(v)))
            .join(' | ')
            .trimEnd();
    return [
        line(names),
        widths.map((w) => '-'.repeat(w)).join('-+-'),
        ...cells.map(line),
    ].join('\n');
};

const SQL_FILE = {
    name: 'sql-file',
    value: '<文件.sql>',
    description: '从文件读 SQL（语句复杂、引号难转义时用）',
};

const readSql = ({ host, options, positionals }: CliContext, cmd: string) => {
    const sqlFile = str(options['sql-file']);
    if (sqlFile && positionals.length) {
        throw new CliError('SQL 和 --sql-file 只能写一个', EXIT.USAGE);
    }
    const sql = sqlFile
        ? host.readText(host.resolvePath(host.cwd, sqlFile))
        : positionals.join(' ');
    if (!sql.trim()) {
        throw new CliError(
            `请写 SQL，如 dbdraft ${cmd} "select 1" --conn 测试库`,
            EXIT.USAGE
        );
    }
    return sql;
};

export const explain: CliCommand = {
    name: 'explain',
    summary:
        '看一条语句在真实库上的执行计划（不带 ANALYZE，不执行语句）；写语句也只看计划，ClickHouse 只能看查询',
    project: true,
    args: [
        {
            name: 'SQL',
            description: '一条语句，含空格时加引号；也可以用 --sql-file',
        },
    ],
    options: [CONN, SQL_FILE],
    output: '{ connection, database, ms, plan, fullScans }；plan 是缩进的步骤树文字（操作、表或索引、估算行数和成本，全表扫描标为 [全表扫描]），解析不了时是数据库返回的原文',
    examples: [
        'dbdraft explain "select * from orders where user_id = 42" --conn 测试库',
        'dbdraft explain --sql-file 统计.sql --conn 测试库',
    ],
    run: async (ctx) => {
        const sql = readSql(ctx, 'explain');
        const { p, databaseType, connection } = directProject(ctx);
        if (!ctx.host.explain) throw new CliError('当前环境不能连接数据库');
        const result = await ctx.host.explain({
            scope: `project-${p.file.id}`,
            projectId: p.file.id,
            projectName: p.file.name,
            connection,
            databaseType,
            sql,
        });
        if (result.error) throw new CliError(`执行计划出错：${result.error}`);
        const plan = planToText(result);
        return {
            data: {
                connection: connection.name,
                database: connection.database || undefined,
                ms: result.ms,
                plan,
                fullScans: countFullScans(result.root),
            },
            text: plan,
        };
    },
};

export const query: CliCommand = {
    name: 'query',
    summary:
        '在真实库上执行一条只读查询（任何连接都不执行写语句）；--out 把全部结果导出到文件',
    project: true,
    args: [
        {
            name: 'SQL',
            description: '一条只读语句，含空格时加引号；也可以用 --sql-file',
        },
    ],
    options: [
        CONN,
        SQL_FILE,
        {
            name: 'limit',
            value: '<行数>',
            description: `最多返回几行，默认 ${QUERY_LIMIT}，最多 ${MAX_QUERY_LIMIT}；--out 时不限`,
        },
        {
            name: 'out',
            value: '<文件>',
            description: `把全部结果流式导出到文件，格式按扩展名：${Object.keys(EXPORT_FORMATS).join('、')}`,
        },
        { name: 'force', description: '--out 的文件已存在时覆盖' },
    ],
    output: '{ connection, database, columns, rowCount, more, ms, rows: [[按 columns 顺序的值]] }；more 为 true 表示还有更多行没返回。--out 时为 { connection, database, file, format, rows, bytes, ms }',
    examples: [
        'dbdraft query "select count(*) from orders" --conn 测试库',
        'dbdraft query "select * from orders where created_at >= current_date" --conn 测试库 --out 今日订单.xlsx',
        'dbdraft query --sql-file 统计.sql --conn 测试库 --format table',
    ],
    run: async (ctx) => {
        const { host, options } = ctx;
        const sql = readSql(ctx, 'query');
        const file = outputPath(host, options);
        const target = file ? exportFormatOf(file) : undefined;
        const limit = parseLimit(options.limit);
        const { p, databaseType, connection } = directProject(ctx);
        const request = {
            scope: `project-${p.file.id}`,
            projectId: p.file.id,
            projectName: p.file.name,
            connection,
            databaseType,
            sql,
        };
        const head = {
            connection: connection.name,
            database: connection.database || undefined,
        };
        if (file && target) {
            if (!host.exportQuery) throw new CliError('当前环境不能连接数据库');
            const result = await host.exportQuery({
                ...request,
                file,
                format: target.format,
                options: target.options,
            });
            return {
                data: {
                    ...head,
                    file,
                    format: target.format,
                    rows: result.rows,
                    bytes: result.bytes,
                    ms: result.ms,
                    ...(result.full ? { full: true } : {}),
                },
                text: `已导出 ${result.rows} 行到 ${file}（${(result.ms / 1000).toFixed(2)} 秒）${result.full ? '，Excel 已写满，后面的行没有导出' : ''}`,
            };
        }
        if (!host.query) throw new CliError('当前环境不能连接数据库');
        const result = await host.query({ ...request, limit });
        const columns = result.columns.map((c) => c.name);
        const tail = result.more
            ? `只返回了前 ${result.rows.length} 行，还有更多；要全部结果请用 --out 导出到文件`
            : `${result.rows.length} 行`;
        return {
            data: {
                ...head,
                columns,
                rowCount: result.rows.length,
                more: result.more,
                ms: result.ms,
                rows: result.rows,
            },
            text: columns.length
                ? `${textTable(columns, result.rows)}\n\n${tail}（${(result.ms / 1000).toFixed(2)} 秒）`
                : `执行完成，没有返回结果（${(result.ms / 1000).toFixed(2)} 秒）`,
        };
    },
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
