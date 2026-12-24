import { tableDetails } from '@/lib/ai/ai-tools';
import { searchSchema } from '@/lib/ai/schema-search';
import type { ProjectSchemaMapEntry } from '@/lib/desktop/project/project-file';
import { agentInit } from './agent-commands';
import { CliError, EXIT, type CliOptionDef } from './args';
import { diff, explain, query, schema } from './db-commands';
import { ddl, dict } from './export-commands';
import { PROJECT_FILE_COMMANDS } from './project-commands';
import type { CliHost } from './host';
import {
    connectionProblem,
    connectionTarget,
    ENV_LABEL,
    projectConnections,
    type LoadedProject,
} from './project';
import { str, tableKind, tableName } from './util';

export interface CliArgDef {
    name: string;
    description: string;
    required?: boolean;
    /** 可以写多个 */
    variadic?: boolean;
}

export interface CliContext {
    host: CliHost;
    positionals: string[];
    options: Record<string, string | true>;
    project: () => LoadedProject;
}

export interface CliOutput {
    data: unknown;
    /** --format table 时的文字版；没有时仍输出 JSON。 */
    text?: string;
    code?: number;
}

export interface CliCommand {
    name: string;
    summary: string;
    args?: CliArgDef[];
    options?: CliOptionDef[];
    /** 需要项目文件（--project） */
    project?: boolean;
    /** 输出内容的说明 */
    output: string;
    examples: string[];
    run: (ctx: CliContext) => CliOutput | Promise<CliOutput>;
}

export const GLOBAL_OPTIONS: CliOptionDef[] = [
    {
        name: 'project',
        value: '<项目.dbm>',
        description: '项目文件；不写时使用当前目录里唯一的 .dbm',
    },
    {
        name: 'format',
        value: '<json|table>',
        description: '输出格式，默认 json；table 给人看',
        choices: ['json', 'table'],
    },
    { name: 'help', description: '显示这条命令的说明' },
];

const mapDomains = (entries: ProjectSchemaMapEntry[]) => [
    ...new Set(entries.map((e) => e.domain).filter(Boolean)),
];

const info: CliCommand = {
    name: 'info',
    summary: '项目概况：数据库类型、表数量、连接和授权状态',
    project: true,
    output: '{ project, file, databaseType, tableCount, viewCount, relationshipCount, groups, connections: [{ name, env, readOnly, host, port, database, allowCli, passwordSaved, usable }], ai: { enabled, hasRules, memoryCount, schemaMapEntries, domains } }',
    examples: ['dbdraft info --project 订单.dbm'],
    run: ({ host, project }) => {
        const p = project();
        const { diagram, ai } = p.file;
        const tables = diagram.tables ?? [];
        const connections = projectConnections(host, p);
        const data = {
            project: p.file.name,
            file: p.path,
            databaseType: diagram.databaseType,
            tableCount: tables.filter((t) => !t.isView).length,
            viewCount: tables.filter((t) => t.isView).length,
            relationshipCount: diagram.relationships?.length ?? 0,
            groups: [...new Set(tables.map((t) => t.group).filter(Boolean))],
            connections,
            ai: {
                enabled: !!ai?.enabled,
                hasRules: !!ai?.rules,
                memoryCount: ai?.memories?.length ?? 0,
                schemaMapEntries: ai?.schemaMap?.entries.length ?? 0,
                domains: mapDomains(ai?.schemaMap?.entries ?? []),
            },
        };
        const text = [
            `项目：${data.project}（${data.databaseType}）`,
            `文件：${data.file}`,
            `表 ${data.tableCount} 张，视图 ${data.viewCount} 个，关系 ${data.relationshipCount} 条`,
            data.groups.length ? `分组：${data.groups.join('、')}` : '',
            `连接：${connections.length ? '' : '无'}`,
            ...connections.map(
                (c) =>
                    `  ${c.name}（${ENV_LABEL[c.env] ?? c.env}${c.readOnly ? '，只读' : ''}）${connectionTarget(c)}  ${connectionProblem(c, host) ?? '命令行可用'}`
            ),
            `库表地图：${data.ai.schemaMapEntries} 张表${data.ai.domains.length ? `，业务域 ${data.ai.domains.join('、')}` : ''}`,
        ].filter(Boolean);
        return { data, text: text.join('\n') };
    },
};

const tables: CliCommand = {
    name: 'tables',
    summary: '表清单，带注释、分组和库表地图里的业务说明',
    project: true,
    options: [
        { name: 'group', value: '<分组>', description: '只列这个分组的表' },
        {
            name: 'domain',
            value: '<业务域>',
            description: '只列库表地图里这个业务域的表',
        },
    ],
    output: '{ databaseType, tableCount, tables: [{ name, kind, comment, group, fieldCount, domain, summary }] }',
    examples: [
        'dbdraft tables --project 订单.dbm',
        'dbdraft tables --domain 会员',
    ],
    run: ({ project, options }) => {
        const { diagram, ai } = project().file;
        const group = str(options.group);
        const domain = str(options.domain);
        const entries = new Map(
            (ai?.schemaMap?.entries ?? []).map((e) => [e.table, e])
        );
        const list = (diagram.tables ?? [])
            .filter((t) => !group || (t.group ?? '') === group)
            .filter(
                (t) => !domain || entries.get(tableName(t))?.domain === domain
            )
            .map((t) => {
                const entry = entries.get(tableName(t));
                return {
                    name: tableName(t),
                    kind: tableKind(t),
                    comment: t.comments || undefined,
                    group: t.group || undefined,
                    fieldCount: t.fields.length,
                    domain: entry?.domain || undefined,
                    summary: entry?.summary || undefined,
                };
            });
        return {
            data: {
                databaseType: diagram.databaseType,
                tableCount: list.length,
                tables: list,
            },
            text: list.length
                ? list
                      .map(
                          (t) =>
                              `${t.name}${t.kind !== 'table' ? `（${t.kind === 'view' ? '视图' : '物化视图'}）` : ''}  ${t.comment ?? ''}  ${t.fieldCount} 个字段${t.domain ? `  [${t.domain}] ${t.summary ?? ''}` : ''}`
                      )
                      .join('\n')
                : '没有符合条件的表',
        };
    },
};

const table: CliCommand = {
    name: 'table',
    summary: '一张或几张表的完整结构：字段、类型、备注、索引、关系',
    project: true,
    args: [
        {
            name: '表名',
            description: '可以带模式名，如 public.orders；可写多个',
            required: true,
            variadic: true,
        },
    ],
    output: '{ databaseType, tables: [{ name, kind, comment, fields: [{ name, type, nullable, primaryKey, unique, default, comment }], indexes }], relationships, notFound }',
    examples: [
        'dbdraft table orders --project 订单.dbm',
        'dbdraft table public.orders public.order_item',
    ],
    run: ({ project, positionals }) => {
        if (!positionals.length) {
            throw new CliError('请写表名，如 dbdraft table orders', EXIT.USAGE);
        }
        const { value, count, missing } = tableDetails(
            project().file.diagram,
            positionals
        );
        if (!count) {
            throw new CliError(
                `找不到表：${missing.join('、')}。用 dbdraft tables 查看全部表`
            );
        }
        const text = value.tables
            .map((t) =>
                [
                    `${t.name}${t.comment ? `  ${t.comment}` : ''}`,
                    ...t.fields.map(
                        (f) =>
                            `  ${f.name}  ${f.type}${f.primaryKey ? '  主键' : ''}${f.nullable ? '' : '  非空'}${f.default !== undefined && f.default !== '' ? `  默认 ${f.default}` : ''}${f.comment ? `  ${f.comment}` : ''}`
                    ),
                    ...t.indexes.map(
                        (i) =>
                            `  ${i.unique ? '唯一索引' : '索引'} ${i.name}（${i.columns.join(', ')}）`
                    ),
                ].join('\n')
            )
            .join('\n\n');
        return {
            data: value,
            text: missing.length
                ? `${text}\n\n找不到：${missing.join('、')}`
                : text,
        };
    },
};

const rules: CliCommand = {
    name: 'rules',
    summary: '项目规范和长期记忆（写 SQL、改结构前应先看）',
    project: true,
    output: '{ rules, memories: [文本] }',
    examples: ['dbdraft rules --project 订单.dbm'],
    run: ({ project }) => {
        const { ai } = project().file;
        const memories = (ai?.memories ?? []).map((m) => m.text);
        return {
            data: { rules: ai?.rules ?? null, memories },
            text: [
                ai?.rules ? `项目规范：\n${ai.rules}` : '项目规范：无',
                memories.length
                    ? `长期记忆：\n${memories.map((m) => `- ${m}`).join('\n')}`
                    : '长期记忆：无',
            ].join('\n\n'),
        };
    },
};

const search: CliCommand = {
    name: 'search',
    summary: '按业务说法在库表地图里找表（如“会员”“下单记录”）',
    project: true,
    args: [
        {
            name: '业务说法',
            description: '用户的原话或关键词；只按业务域列表时可以不写',
        },
    ],
    options: [
        { name: 'domain', value: '<业务域>', description: '限定业务域' },
        { name: 'limit', value: '<数量>', description: '最多返回几张，默认 8' },
    ],
    output: '{ results: [{ table, why, comment, domain, summary, terms, primaryKey, timeFields, statusFields, softDelete, relations }], notes }',
    examples: [
        'dbdraft search "角色有多少个" --project 权限.dbm',
        'dbdraft search --domain 订单',
    ],
    run: ({ project, positionals, options }) => {
        const { diagram, ai } = project().file;
        const query = positionals.join(' ').trim();
        const domain = str(options.domain);
        if (!query && !domain) {
            throw new CliError('请写业务说法或 --domain', EXIT.USAGE);
        }
        const entries = ai?.schemaMap?.entries ?? [];
        const result = searchSchema(diagram, entries, undefined, {
            query,
            ...(domain ? { domain } : {}),
            ...(typeof options.limit === 'string'
                ? { limit: Number(options.limit) }
                : {}),
        });
        if ('error' in result) throw new CliError(String(result.error));
        const data = {
            ...result,
            notes: [
                ...(entries.length
                    ? []
                    : ['库表地图的业务说明还没生成，只按表名、注释和字段匹配']),
                '需要完整字段时用 dbdraft table <表名>',
            ],
        };
        return {
            data,
            text: data.results.length
                ? data.results
                      .map(
                          (r) =>
                              `${r.table}${r.comment ? `  ${r.comment}` : ''}${r.summary ? `\n  ${r.summary}` : ''}${r.why?.length ? `\n  命中：${r.why.join('、')}` : ''}`
                      )
                      .join('\n')
                : '没有找到相关的表',
        };
    },
};

/** 每一项后续加入的命令都写在这里，帮助和说明自动生成。 */
export const PROJECT_COMMANDS: CliCommand[] = [
    info,
    tables,
    table,
    search,
    rules,
    ddl,
    dict,
    schema,
    diff,
    query,
    explain,
    ...PROJECT_FILE_COMMANDS,
    agentInit,
];
