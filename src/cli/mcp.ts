// dbdraft mcp：通过标准输入输出提供 MCP 服务。
// 和内置 AI 同名的只读工具返回与内置 AI 相同的内容；其余工具转成对应的命令行命令执行，结果、限制与命令行一致。
import { runAiTool, type AiToolResult } from '@/lib/ai/ai-tools';
import { searchMemory } from '@/lib/ai/memory-search';
import { searchSchemaTool } from '@/lib/ai/schema-search';
import { DatabaseType } from '@/lib/domain/database-type';
import { CliError, EXIT, parseArgs } from './args';
import type { CliHost } from './host';
import {
    connectionProblem,
    loadProject,
    projectConnections,
    type LoadedProject,
} from './project';

export interface McpRunResult {
    code: number;
    stdout: string;
    stderr: string;
}

type RunCli = (argv: string[], host: CliHost) => Promise<McpRunResult>;

type Input = Record<string, unknown>;

interface McpToolContext {
    host: CliHost;
    run: RunCli;
    /** 本次调用用的项目文件（完整路径）；没有时为 undefined。 */
    project?: string;
    /** 远程方式（--dir）：Agent 用项目名访问开放目录里的项目，不能读写服务器上的其他文件。 */
    remote?: boolean;
}

interface McpTool {
    name: string;
    title: string;
    description: string;
    inputSchema: Record<string, unknown>;
    readOnly: boolean;
    call: (input: Input, ctx: McpToolContext) => Promise<AiToolResult>;
}

export const MCP_QUERY_LIMIT = 200;
export const MCP_MAX_QUERY_LIMIT = 1000;

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const list = (v: unknown) =>
    Array.isArray(v)
        ? v.filter((x): x is string => typeof x === 'string' && !!x.trim())
        : [];

const projectArg = {
    type: 'string',
    description:
        '项目文件（.dbm）路径，建议写绝对路径；启动 dbdraft mcp 时用 --project 指定过可以不传',
};

const connectionArg = {
    type: 'string',
    description: 'list_connections 返回的可用连接名',
};

const forceArg = {
    type: 'boolean',
    description: 'out 指定的文件已存在时覆盖',
};

const outArg = (description: string) => ({ type: 'string', description });

const withProject = (
    properties: Record<string, unknown>,
    required: string[] = []
) => ({
    type: 'object',
    properties: { ...properties, project: projectArg },
    ...(required.length ? { required } : {}),
});

const needProject = (ctx: McpToolContext) => {
    if (!ctx.project) {
        throw new CliError(
            ctx.remote
                ? '请传 project（项目名，见 list_projects）'
                : '请传 project（.dbm 文件的路径），或在启动 dbdraft mcp 时用 --project 指定',
            EXIT.USAGE
        );
    }
    return ctx.project;
};

const load = (ctx: McpToolContext): LoadedProject =>
    loadProject(ctx.host, needProject(ctx));

/** 命令行的报错里提到的命令和选项，换成 MCP 的工具名和参数名。 */
const HINTS: [RegExp, string][] = [
    [/dbdraft info/g, 'list_connections'],
    [/dbdraft tables/g, 'get_diagram_overview'],
    [/dbdraft guide/g, 'new_project 的说明'],
    [/不写表名可以列出全部表/g, '不传 tables 可以列出全部表'],
    [/--conn(?![-\w])/g, 'connection'],
    [/--force/g, 'force'],
    [/--out/g, 'out'],
    [/--limit/g, 'limit'],
];

const compact = (stdout: string) => {
    const trimmed = stdout.trim();
    try {
        return JSON.stringify(JSON.parse(trimmed));
    } catch {
        return trimmed;
    }
};

/** 执行一条命令行命令：成功时返回 JSON 输出，失败时返回原因和退出码说明。 */
const cli = async (
    ctx: McpToolContext,
    argv: string[]
): Promise<AiToolResult> => {
    const result = await ctx.run(argv, ctx.host);
    if (result.code === EXIT.OK) return { text: compact(result.stdout) };
    const reason = HINTS.reduce(
        (s, [pattern, to]) => s.replace(pattern, to),
        result.stderr.trim().replace(/^错误：/, '') || '执行失败，没有说明'
    );
    const kind =
        result.code === EXIT.DENIED
            ? '（被拒绝）'
            : result.code === EXIT.USAGE
              ? '（参数有误）'
              : '';
    return { text: `${reason}${kind}`, isError: true };
};

/** 和 list_connections 一样，不把连接的地址和账号交给 Agent。 */
const withoutAddress = async (pending: Promise<AiToolResult>) => {
    const result = await pending;
    if (result.isError) return result;
    const data = JSON.parse(result.text) as {
        connections?: Record<string, unknown>[];
    };
    data.connections = data.connections?.map((c) => ({
        ...c,
        host: undefined,
        port: undefined,
        user: undefined,
    }));
    return { text: JSON.stringify(data) };
};

const projectFlag = (ctx: McpToolContext) => ['--project', needProject(ctx)];

const flag = (name: string, on: unknown) => (on === true ? [`--${name}`] : []);

const option = (name: string, value: unknown) => {
    const v = typeof value === 'number' ? String(value) : text(value);
    return v ? [`--${name}`, v] : [];
};

const requireText = (input: Input, key: string) => {
    const v = text(input[key]);
    if (!v) throw new CliError(`${key} 不能为空`, EXIT.USAGE);
    return v;
};

const aiTool = (name: string, input: Input, project: LoadedProject) => {
    const { diagram, ai } = project.file;
    return runAiTool(name, input, {
        diagram,
        addProposal: () => {
            throw new Error('dbdraft mcp 不能提交提案');
        },
        searchMemory: (query) => searchMemory(ai, query),
        searchSchema: (args) =>
            searchSchemaTool(
                diagram,
                ai?.schemaMap?.entries ?? [],
                undefined,
                args
            ),
    });
};

const queryLimit = (value: unknown) => {
    if (value === undefined || value === null) return MCP_QUERY_LIMIT;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1) {
        throw new CliError('limit 要写正整数', EXIT.USAGE);
    }
    if (n > MCP_MAX_QUERY_LIMIT) {
        throw new CliError(
            `limit 最多 ${MCP_MAX_QUERY_LIMIT} 行；要拿全部结果请用 export_query 导出到文件`,
            EXIT.USAGE
        );
    }
    return n;
};

const TOOLS: McpTool[] = [
    {
        name: 'get_diagram_overview',
        title: '关系图概况',
        description:
            '读取当前关系图概况：数据库类型、分组、每张表的名称/注释/类型（表、视图、物化视图）/字段数。先调用它了解现状。',
        inputSchema: withProject({
            group: {
                type: 'string',
                description: '只看某个分组；不传则返回全部',
            },
        }),
        readOnly: true,
        call: async (input, ctx) =>
            aiTool('get_diagram_overview', input, load(ctx)),
    },
    {
        name: 'get_tables',
        title: '表结构',
        description:
            '读取指定表的完整结构：字段（类型、可空、主键、默认值、注释）、索引、以及与它们相关的关系。',
        inputSchema: withProject(
            {
                tables: {
                    type: 'array',
                    items: { type: 'string' },
                    minItems: 1,
                    description: '表名，可写 schema.table',
                },
            },
            ['tables']
        ),
        readOnly: true,
        call: async (input, ctx) => aiTool('get_tables', input, load(ctx)),
    },
    {
        name: 'search_schema',
        title: '按业务说法找表',
        description:
            '在库表地图里按业务说法找表：匹配表名、表注释、字段，以及自动生成或用户整理的业务说明、业务域和业务词（同义词）。返回最相关的表和匹配原因，附主键、时间字段、状态字段、软删除、关系（含推断）。用户用业务说法（如“会员”“下单记录”“风控规则”）提到表、不确定是哪张表时先用它；只传 domain 时列出该业务域的表。',
        inputSchema: withProject({
            query: {
                type: 'string',
                description: '业务说法或关键词，空格分隔，中英文都可以',
            },
            domain: {
                type: 'string',
                description: '只在这个业务域里找',
            },
            limit: {
                type: 'number',
                description: '最多返回几张表，默认 8，最多 20',
            },
        }),
        readOnly: true,
        call: async (input, ctx) => aiTool('search_schema', input, load(ctx)),
    },
    {
        name: 'search_memory',
        title: '查项目记忆',
        description:
            '按关键词检索本项目的长期记忆和历史对话摘要（以前做过的决定、原因、放弃过的方案）。用户提到“之前、上次、为什么当时”，或要改动以前讨论过的表时先查一下。',
        inputSchema: withProject(
            {
                query: {
                    type: 'string',
                    description: '关键词，可以是表名、字段名或主题，空格分隔',
                },
            },
            ['query']
        ),
        readOnly: true,
        call: async (input, ctx) => aiTool('search_memory', input, load(ctx)),
    },
    {
        name: 'get_rules',
        title: '项目规范',
        description:
            '读取项目规范和全部长期记忆。写 SQL、建议改结构前先看一遍，按规范来。',
        inputSchema: withProject({}),
        readOnly: true,
        call: (_input, ctx) => cli(ctx, ['rules', ...projectFlag(ctx)]),
    },
    {
        name: 'list_connections',
        title: '可用连接',
        description:
            '列出本项目里允许命令行使用的数据库连接：名称、数据库类型、环境（dev 开发 / test 测试 / staging 预发 / prod 生产）、是否只读、默认库；不含地址和账号。unavailable 里是暂时不能用的连接和原因，需要用户在 DBDraft 的连接设置里勾选“允许命令行使用”并保存密码。',
        inputSchema: withProject({}),
        readOnly: true,
        call: async (_input, ctx) => {
            const p = load(ctx);
            const infos = projectConnections(ctx.host, p);
            const databaseType = p.file.diagram.databaseType;
            const connections = p.file.connections.flatMap((c, i) =>
                infos[i].usable && !infos[i].grantStale
                    ? [
                          {
                              name: c.name,
                              databaseType,
                              env: c.env,
                              readOnly: c.readOnly,
                              database: c.database || undefined,
                          },
                      ]
                    : []
            );
            const unavailable = infos.flatMap((c) => {
                const reason = connectionProblem(c, ctx.host);
                return reason ? [{ name: c.name, reason }] : [];
            });
            return {
                text: JSON.stringify({
                    connections,
                    ...(unavailable.length ? { unavailable } : {}),
                }),
            };
        },
    },
    {
        name: 'get_db_schema',
        title: '真实库结构',
        description:
            '读取真实数据库的结构（不是关系图），用连接的默认库。不传 tables：列出全部表和视图；传 tables：返回这些表的列（类型、非空、主键、注释）、索引和关系。写查询以真实库为准；关系图里有、真实库里没有的字段，可以用 compare_db 核对。',
        inputSchema: withProject(
            {
                connection: connectionArg,
                schema: {
                    type: 'string',
                    description: 'PostgreSQL 的模式名，只列这个模式的表',
                },
                tables: {
                    type: 'array',
                    items: { type: 'string' },
                    maxItems: 20,
                    description:
                        '表名，可写 schema.table（PostgreSQL）或 database.table（MySQL、ClickHouse）',
                },
            },
            ['connection']
        ),
        readOnly: true,
        call: (input, ctx) =>
            cli(ctx, [
                'schema',
                ...projectFlag(ctx),
                '--conn',
                requireText(input, 'connection'),
                ...option('schema', input.schema),
                '--',
                ...list(input.tables).slice(0, 20),
            ]),
    },
    {
        name: 'run_query',
        title: '只读查询',
        description: `在允许命令行使用的连接上执行一条只读查询（SELECT、SHOW、DESCRIBE、不带 ANALYZE 的 EXPLAIN），任何连接都不执行写语句和 DDL。返回列名和行（每行是按列名顺序的值数组），默认最多 ${MCP_QUERY_LIMIT} 行、最多 ${MCP_MAX_QUERY_LIMIT} 行；more 为 true 表示还有更多行。查明细时加 LIMIT，统计用聚合；要全部结果用 export_query 导出到文件。每次执行都会记进项目的执行历史。报错时根据错误修正后再调用，不要重复提交相同的语句。`,
        inputSchema: withProject(
            {
                connection: connectionArg,
                sql: { type: 'string', description: '一条只读语句' },
                summary: {
                    type: 'string',
                    description: '一句话说明这条查询查什么',
                },
                limit: {
                    type: 'number',
                    description: `最多返回几行，默认 ${MCP_QUERY_LIMIT}，最多 ${MCP_MAX_QUERY_LIMIT}`,
                },
            },
            ['connection', 'sql']
        ),
        readOnly: true,
        call: (input, ctx) =>
            cli(ctx, [
                'query',
                ...projectFlag(ctx),
                '--conn',
                requireText(input, 'connection'),
                '--limit',
                String(queryLimit(input.limit)),
                '--',
                requireText(input, 'sql'),
            ]),
    },
    {
        name: 'explain_query',
        title: '执行计划',
        description:
            '看一条语句在真实库上的执行计划（EXPLAIN，不带 ANALYZE）：只让数据库给出计划，不执行语句，不会改数据，UPDATE、DELETE 也只看计划（ClickHouse 只能看查询）。返回缩进的步骤树文字：每步的操作、表或索引、估算行数和成本，全表扫描标为 [全表扫描]，fullScans 为全表扫描的步数。查询慢、要判断有没有走索引或该加什么索引时用；不要为此用 run_query 执行 EXPLAIN ANALYZE。',
        inputSchema: withProject(
            {
                connection: connectionArg,
                sql: { type: 'string', description: '一条语句' },
            },
            ['connection', 'sql']
        ),
        readOnly: true,
        call: (input, ctx) =>
            cli(ctx, [
                'explain',
                ...projectFlag(ctx),
                '--conn',
                requireText(input, 'connection'),
                '--',
                requireText(input, 'sql'),
            ]),
    },
    {
        name: 'export_query',
        title: '导出查询结果',
        description:
            '执行一条只读查询，把全部结果流式写到文件，不返回行。格式按 out 的扩展名：.csv、.xlsx、.json、.jsonl、.md、.sql（INSERT 语句）。返回文件路径、行数和大小。',
        inputSchema: withProject(
            {
                connection: connectionArg,
                sql: { type: 'string', description: '一条只读语句' },
                out: outArg('保存位置，建议写绝对路径'),
                force: forceArg,
            },
            ['connection', 'sql', 'out']
        ),
        readOnly: false,
        call: (input, ctx) =>
            cli(ctx, [
                'query',
                ...projectFlag(ctx),
                '--conn',
                requireText(input, 'connection'),
                '--out',
                requireText(input, 'out'),
                ...flag('force', input.force),
                '--',
                requireText(input, 'sql'),
            ]),
    },
    {
        name: 'compare_db',
        title: '与数据库比较',
        description:
            '比较设计（关系图）与真实库，返回有差异的表、字段，以及把库改成设计的增量 DDL。只输出，不执行；DROP 语句只保留为注释。增量 DDL 由用户决定是否执行。',
        inputSchema: withProject(
            {
                connection: connectionArg,
                ignore_case: {
                    type: 'boolean',
                    description: '表名、字段名忽略大小写',
                },
                ignore_comments: { type: 'boolean', description: '忽略注释' },
                ignore_defaults: {
                    type: 'boolean',
                    description: '忽略默认值',
                },
                ignore_indexes: { type: 'boolean', description: '忽略索引' },
                out: outArg('把增量 DDL 写到这个 .sql 文件，不在结果里返回'),
                force: forceArg,
            },
            ['connection']
        ),
        readOnly: true,
        call: (input, ctx) =>
            cli(ctx, [
                'diff',
                ...projectFlag(ctx),
                '--conn',
                requireText(input, 'connection'),
                ...flag('ignore-case', input.ignore_case),
                ...flag('ignore-comments', input.ignore_comments),
                ...flag('ignore-defaults', input.ignore_defaults),
                ...flag('ignore-indexes', input.ignore_indexes),
                ...option('out', input.out),
                ...flag('force', input.force),
            ]),
    },
    {
        name: 'export_ddl',
        title: '导出建表语句',
        description:
            '导出建表 DDL，与 DBDraft 界面“导出 SQL”的结果相同。不传 out 时在结果里返回 SQL。',
        inputSchema: withProject({
            tables: {
                type: 'array',
                items: { type: 'string' },
                description: '只导出这些表；不传则导出全部',
            },
            dialect: {
                type: 'string',
                enum: Object.values(DatabaseType),
                description:
                    '目标数据库，默认是项目的数据库类型；PostgreSQL 项目还可以导出为 mysql、mariadb、sql_server，任何项目都可以导出为 generic',
            },
            out: outArg('写到这个 .sql 文件'),
            force: forceArg,
        }),
        readOnly: false,
        call: (input, ctx) =>
            cli(ctx, [
                'ddl',
                ...projectFlag(ctx),
                ...option('dialect', input.dialect),
                ...option('out', input.out),
                ...flag('force', input.force),
                '--',
                ...list(input.tables),
            ]),
    },
    {
        name: 'export_dict',
        title: '导出数据字典',
        description:
            '导出 Word 数据字典（.docx），与 DBDraft 界面“导出数据字典”相同（不含 AI 生成的业务说明）。',
        inputSchema: withProject(
            {
                out: outArg('保存位置，以 .docx 结尾'),
                group: {
                    type: 'string',
                    description: '只导出这个分组；“未分组”表示没有分组的表',
                },
                views: { type: 'boolean', description: '包含视图' },
                force: forceArg,
            },
            ['out']
        ),
        readOnly: false,
        call: (input, ctx) =>
            cli(ctx, [
                'dict',
                ...projectFlag(ctx),
                '--out',
                requireText(input, 'out'),
                ...option('group', input.group),
                ...flag('views', input.views),
                ...flag('force', input.force),
            ]),
    },
    {
        name: 'new_project',
        title: '新建项目',
        description:
            '新建 DBDraft 项目文件（.dbm）：空白、从建表语句文件导入（from_ddl），或读某个连接的库结构（from_conn）。from_conn 的连接来自已有项目（from_project，不传则用当前项目；须已允许命令行使用，密码和命令行授权一并复制，“允许 AI 使用”不复制），或来自手写的连接配置文件 conn_file（这种方式需要用户在终端输入密码，通过 MCP 时只能先建出带连接的项目，之后由用户在 DBDraft 里填写密码）。文件已存在时要传 force，覆盖前会留一份备份；项目正在 DBDraft 里打开时拒绝覆盖。之后的工具调用传 project 为新文件即可。',
        inputSchema: {
            type: 'object',
            properties: {
                file: {
                    type: 'string',
                    description: '新项目的路径，以 .dbm 结尾，建议写绝对路径',
                },
                database_type: {
                    type: 'string',
                    enum: Object.values(DatabaseType),
                    description: '数据库类型；从连接新建时可以不传',
                },
                name: { type: 'string', description: '项目名，默认用文件名' },
                from_ddl: {
                    type: 'string',
                    description: '建表语句（CREATE TABLE）文件的路径',
                },
                from_conn: {
                    type: 'string',
                    description: '读这个连接的库结构建出设计',
                },
                from_project: {
                    type: 'string',
                    description: 'from_conn 的连接所在的已有项目',
                },
                conn_file: {
                    type: 'string',
                    description:
                        '手写的连接配置文件（.ini，每段一个连接，段名即连接名，不能写密码）',
                },
                force: {
                    type: 'boolean',
                    description: '文件已存在时覆盖（先留备份）',
                },
            },
            required: ['file'],
        },
        readOnly: false,
        call: (input, ctx) => {
            const fromConn = text(input.from_conn);
            const connFile = text(input.conn_file);
            const source = fromConn
                ? text(input.from_project) ||
                  (connFile ? '' : (ctx.project ?? ''))
                : '';
            return withoutAddress(
                cli(ctx, [
                    'new',
                    ...option('db', input.database_type),
                    ...option('name', input.name),
                    ...option('from-ddl', input.from_ddl),
                    ...option('from-conn', fromConn),
                    ...option('conn-file', connFile),
                    ...option('project', source),
                    ...flag('force', input.force),
                    '--',
                    requireText(input, 'file'),
                ])
            );
        },
    },
    {
        name: 'open_project',
        title: '在 DBDraft 中打开',
        description:
            '在 DBDraft 桌面版中打开项目，方便用户查看关系图、勾选“允许命令行使用”或填写密码。DBDraft 已经开着时切换到这个项目。',
        inputSchema: {
            type: 'object',
            properties: {
                project: projectArg,
            },
        },
        readOnly: false,
        call: (_input, ctx) => cli(ctx, ['open', '--', needProject(ctx)]),
    },
];

export const MCP_TOOL_NAMES = TOOLS.map((t) => t.name);

/** 给调用文档用的工具说明（不含实现）。 */
export const MCP_TOOL_SPECS = TOOLS.map(
    ({ name, title, description, inputSchema, readOnly }) => ({
        name,
        title,
        description,
        inputSchema,
        readOnly,
    })
);

export const MCP_INSTRUCTIONS = [
    'DBDraft 是数据库设计工具，项目文件是 .dbm。这些工具读取项目里的设计（关系图、库表地图、项目规范），并通过用户允许的连接读取真实库结构、执行只读查询、导出结果。',
    '典型流程：get_diagram_overview 看概况 → 用户用业务说法提到表时先 search_schema → get_tables 看字段 → 写 SQL 前 get_rules 看规范 → list_connections 找可用连接 → run_query 查询（大结果用 export_query 导出）→ compare_db 核对设计和真实库。没有项目时用 new_project 新建。',
    '限制：只能用用户在 DBDraft 里勾选过“允许命令行使用”并保存了密码的连接；任何连接都只执行只读语句；不能修改关系图，结构变更请给出建议或 DDL，由用户在 DBDraft 里处理。',
    '启动时没有用 --project 指定项目时，每次调用都要传 project（.dbm 的绝对路径）。其他路径参数建议写绝对路径；相对路径按项目文件所在的目录解析。',
].join('\n');

interface JsonRpcMessage {
    jsonrpc?: string;
    id?: string | number | null;
    method?: string;
    params?: Record<string, unknown>;
}

export interface McpSession {
    /** 处理一条消息；通知和被取消的请求返回 null。 */
    handle: (message: unknown) => Promise<Record<string, unknown> | null>;
}

const dirOf = (host: CliHost, file: string) => host.resolvePath(file, '..');

export const MCP_DEFAULT_PORT = 8765;

/** dbdraft mcp 的选项，也用于生成帮助和调用文档。 */
export const MCP_OPTIONS = [
    {
        name: 'project',
        value: '<项目.dbm>',
        description: '默认项目，之后的调用可以不传 project（标准输入输出方式）',
    },
    {
        name: 'http',
        description:
            '以 HTTP 方式提供服务（MCP 标准的 Streamable HTTP，地址 /mcp），必须设置访问令牌并用 --dir 指定项目目录',
    },
    {
        name: 'dir',
        value: '<目录>',
        description:
            '只开放这个目录里的项目，Agent 用项目名访问；不能读写服务器上的其他文件',
    },
    {
        name: 'host',
        value: '<地址>',
        description: 'HTTP 监听地址，默认 127.0.0.1（只有本机能访问）',
    },
    {
        name: 'port',
        value: '<端口>',
        description: `HTTP 端口，默认 ${MCP_DEFAULT_PORT}`,
    },
    {
        name: 'token-file',
        value: '<文件>',
        description:
            '访问令牌文件（第一行是令牌）；不写时读环境变量 DBDRAFT_MCP_TOKEN_FILE 指定的文件或 DBDRAFT_MCP_TOKEN。令牌不能写在参数里',
    },
];

export interface McpOptions {
    /** 默认项目的完整路径 */
    project?: string;
    /** 开放的项目目录（完整路径）；设置后进入远程方式 */
    dir?: string;
    http?: { host: string; port: number; tokenFile?: string };
}

/** 解析并检查 dbdraft mcp 的参数。参数有误时抛出 CliError。 */
export const parseMcpArgs = (args: string[], host: CliHost): McpOptions => {
    const { options, positionals } = parseArgs(args, MCP_OPTIONS);
    if (positionals.length) {
        throw new CliError(
            `dbdraft mcp 不接受参数：${positionals.join(' ')}`,
            EXIT.USAGE
        );
    }
    const result: McpOptions = {};
    if (typeof options.project === 'string') {
        result.project = host.resolvePath(host.cwd, options.project);
        if (!host.exists(result.project)) {
            throw new CliError(`找不到项目文件：${result.project}`, EXIT.USAGE);
        }
    }
    if (typeof options.dir === 'string') {
        if (result.project) {
            throw new CliError('--dir 和 --project 只能用一个', EXIT.USAGE);
        }
        result.dir = host.resolvePath(host.cwd, options.dir);
        if (!host.exists(result.dir)) {
            throw new CliError(`找不到项目目录：${result.dir}`, EXIT.USAGE);
        }
    }
    const httpOnly = ['host', 'port', 'token-file'].filter(
        (name) => options[name] !== undefined
    );
    if (!options.http) {
        if (httpOnly.length) {
            throw new CliError(
                `--${httpOnly[0]} 要和 --http 一起用`,
                EXIT.USAGE
            );
        }
        return result;
    }
    if (!result.dir) {
        throw new CliError(
            'HTTP 方式要用 --dir 指定开放的项目目录，Agent 只能访问这个目录里的项目',
            EXIT.USAGE
        );
    }
    const port =
        options.port === undefined ? MCP_DEFAULT_PORT : Number(options.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new CliError('--port 要写 1 到 65535 之间的整数', EXIT.USAGE);
    }
    result.http = {
        host: typeof options.host === 'string' ? options.host : '127.0.0.1',
        port,
        ...(typeof options['token-file'] === 'string'
            ? {
                  tokenFile: host.resolvePath(host.cwd, options['token-file']),
              }
            : {}),
    };
    return result;
};

const remoteProjectArg = {
    type: 'string',
    description: '项目名，见 list_projects',
};

/** 远程方式下去掉的工具：写服务器上的文件、读任意路径或打开界面。 */
const REMOTE_HIDDEN = new Set([
    'export_query',
    'export_dict',
    'new_project',
    'open_project',
]);

/** 远程方式下的工具：project 改为项目名，去掉写文件的 out 和 force，剩下的都只读。 */
const remoteTool = (tool: McpTool): McpTool => {
    const schema = tool.inputSchema as {
        properties?: Record<string, unknown>;
    };
    const properties = Object.fromEntries(
        Object.entries(schema.properties ?? {})
            .filter(([key]) => key !== 'out' && key !== 'force')
            .map(([key, value]) => [
                key,
                key === 'project' ? remoteProjectArg : value,
            ])
    );
    return {
        ...tool,
        inputSchema: { ...schema, properties },
        readOnly: true,
        call: (input, ctx) => {
            if (text(input.out)) {
                throw new CliError(
                    '远程方式不能把结果写到服务器上的文件，请去掉 out，结果在返回内容里',
                    EXIT.USAGE
                );
            }
            return tool.call(input, ctx);
        },
    };
};

const LIST_PROJECTS = {
    name: 'list_projects',
    title: '项目列表',
    description:
        '列出服务端开放的 DBDraft 项目：name（调用其他工具时作为 project 传入）、项目名、数据库类型、表数量。',
};

const listProjectsTool = (dir: string): McpTool => ({
    ...LIST_PROJECTS,
    inputSchema: { type: 'object', properties: {} },
    readOnly: true,
    call: async (_input, ctx) => {
        const projects = ctx.host
            .listDir(dir)
            .filter((f) => f.toLowerCase().endsWith('.dbm'))
            .sort()
            .map((f) => {
                const name = f.slice(0, -4);
                try {
                    const { file } = loadProject(
                        ctx.host,
                        ctx.host.resolvePath(dir, f)
                    );
                    return {
                        name,
                        project: file.name,
                        databaseType: file.diagram.databaseType,
                        tableCount: (file.diagram.tables ?? []).filter(
                            (t) => !t.isView
                        ).length,
                    };
                } catch {
                    return { name, error: '项目文件读取失败' };
                }
            });
        return { text: JSON.stringify({ projects }) };
    },
});

/** 远程方式：project 只能是开放目录里的项目名，不能是路径。 */
const remoteProjectFile = (host: CliHost, dir: string, name: string) => {
    if (/[\\/]/.test(name) || name.startsWith('.') || name.includes(':')) {
        throw new CliError(
            'project 只能写项目名（见 list_projects），不能写路径',
            EXIT.USAGE
        );
    }
    const file = host.resolvePath(
        dir,
        /\.dbm$/i.test(name) ? name : `${name}.dbm`
    );
    if (!host.exists(file)) {
        throw new CliError(
            `没有名为「${name}」的项目，可用的项目见 list_projects`,
            EXIT.USAGE
        );
    }
    return file;
};

const REMOTE_INSTRUCTIONS =
    '这是远程 DBDraft 服务：先用 list_projects 看有哪些项目，之后每次调用传 project 为项目名；不能导出文件、新建项目或打开界面，结果都在返回内容里。';

/** 给调用文档用的远程方式说明。 */
export const MCP_REMOTE_SPEC = {
    listProjects: LIST_PROJECTS,
    hidden: [...REMOTE_HIDDEN],
    instructions: REMOTE_INSTRUCTIONS,
};

/** 解析 dbdraft mcp 的参数，检查 --project，返回处理消息的会话。参数有误时抛出 CliError。 */
export const createMcpSession = (
    args: string[],
    host: CliHost,
    run: RunCli
): McpSession => {
    const { project: defaultProject, dir } = parseMcpArgs(args, host);
    const remote = !!dir;
    const tools = dir
        ? [
              listProjectsTool(dir),
              ...TOOLS.filter((t) => !REMOTE_HIDDEN.has(t.name)).map(
                  remoteTool
              ),
          ]
        : TOOLS;
    const base: CliHost = defaultProject
        ? { ...host, cwd: dirOf(host, defaultProject) }
        : host;

    const callTool = async (params: Record<string, unknown> | undefined) => {
        const tool = tools.find((t) => t.name === params?.name);
        if (!tool) return undefined;
        const input =
            params?.arguments && typeof params.arguments === 'object'
                ? (params.arguments as Input)
                : {};
        try {
            const name = text(input.project);
            const project = !name
                ? defaultProject
                : dir
                  ? remoteProjectFile(host, dir, name)
                  : base.resolvePath(base.cwd, name);
            const callHost =
                !defaultProject && project
                    ? { ...host, cwd: dirOf(host, project) }
                    : base;
            return await tool.call(input, {
                host: callHost,
                run,
                project,
                remote,
            });
        } catch (error) {
            return {
                text: error instanceof Error ? error.message : String(error),
                isError: true,
            };
        }
    };

    // 一次只执行一个工具：取消时只停当前这条，执行历史的顺序也和调用顺序一致。
    let queue: Promise<unknown> = Promise.resolve();
    let running: string | number | undefined;
    const cancelled = new Set<string | number>();

    const handle = async (raw: unknown) => {
        const message = (raw ?? {}) as JsonRpcMessage;
        const { id, method, params } = message;
        if (typeof method !== 'string') {
            return {
                jsonrpc: '2.0',
                id: id ?? null,
                error: { code: -32600, message: '无效的请求' },
            };
        }
        if (id === undefined || id === null) {
            if (method === 'notifications/cancelled') {
                const target = params?.requestId as string | number;
                cancelled.add(target);
                if (target === running) host.cancelRunning?.();
            }
            return null;
        }
        const reply = (result: unknown) => ({ jsonrpc: '2.0', id, result });
        const fail = (code: number, text: string) => ({
            jsonrpc: '2.0',
            id,
            error: { code, message: text },
        });
        switch (method) {
            case 'initialize': {
                const asked = String(params?.protocolVersion ?? '');
                return reply({
                    protocolVersion: PROTOCOL_VERSIONS.includes(asked)
                        ? asked
                        : PROTOCOL_VERSIONS[0],
                    capabilities: { tools: { listChanged: false } },
                    serverInfo: {
                        name: 'dbdraft',
                        title: 'DBDraft',
                        version: host.version,
                    },
                    instructions: remote
                        ? `${MCP_INSTRUCTIONS}\n${REMOTE_INSTRUCTIONS}`
                        : MCP_INSTRUCTIONS,
                });
            }
            case 'ping':
                return reply({});
            case 'tools/list':
                return reply({
                    tools: tools.map((t) => ({
                        name: t.name,
                        title: t.title,
                        description: t.description,
                        inputSchema: t.inputSchema,
                        annotations: {
                            title: t.title,
                            readOnlyHint: t.readOnly,
                            destructiveHint: false,
                            openWorldHint: false,
                        },
                    })),
                });
            case 'tools/call': {
                if (!tools.some((t) => t.name === params?.name)) {
                    return fail(-32602, `未知工具：${String(params?.name)}`);
                }
                const job = queue.then(async () => {
                    if (cancelled.delete(id)) return null;
                    running = id;
                    try {
                        return await callTool(params);
                    } finally {
                        running = undefined;
                    }
                });
                queue = job.catch(() => undefined);
                const result = await job;
                if (cancelled.delete(id) || !result) return null;
                return reply({
                    content: [{ type: 'text', text: result.text }],
                    isError: !!result.isError,
                });
            }
            default:
                return fail(-32601, `不支持的方法：${method}`);
        }
    };

    return { handle };
};
