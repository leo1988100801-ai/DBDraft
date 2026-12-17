const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { AGENT_IDS } = require('./external-agents.cjs');

/**
 * A stateless MCP server (streamable HTTP, JSON responses) bound to
 * 127.0.0.1. Every tool call is forwarded to the renderer, which owns the
 * live diagram; nothing here touches files or the network.
 */
const fieldSchema = {
    type: 'object',
    properties: {
        name: { type: 'string' },
        type: {
            type: 'string',
            description:
                '目标数据库的原生类型写法，如 varchar(64)、Decimal(18,2)、LowCardinality(String)；不要带 unsigned / zerofill，库稿不记录这类修饰',
        },
        nullable: { type: 'boolean' },
        primaryKey: { type: 'boolean' },
        unique: { type: 'boolean' },
        autoIncrement: { type: 'boolean' },
        default: {
            type: ['string', 'null'],
            description:
                '默认值表达式，如 0、CURRENT_TIMESTAMP；不要带 ON UPDATE',
        },
        comment: { type: ['string', 'null'] },
    },
    required: ['name', 'type'],
};

const indexSchema = {
    type: 'object',
    properties: {
        name: { type: 'string' },
        columns: { type: 'array', items: { type: 'string' }, minItems: 1 },
        unique: { type: 'boolean' },
    },
    required: ['columns'],
};

const TOOLS = [
    {
        name: 'get_diagram_overview',
        description:
            '读取当前关系图概况：数据库类型、分组、每张表的名称/注释/类型（表、视图、物化视图）/字段数。先调用它了解现状。',
        inputSchema: {
            type: 'object',
            properties: {
                group: {
                    type: 'string',
                    description: '只看某个分组；不传则返回全部',
                },
            },
        },
    },
    {
        name: 'get_tables',
        description:
            '读取指定表的完整结构：字段（类型、可空、主键、默认值、注释）、索引、以及与它们相关的关系。',
        inputSchema: {
            type: 'object',
            properties: {
                tables: {
                    type: 'array',
                    items: { type: 'string' },
                    minItems: 1,
                    description: '表名，可写 schema.table',
                },
            },
            required: ['tables'],
        },
    },
    {
        name: 'propose_changes',
        description:
            '提交一批结构变更提案。不会直接修改关系图：用户在 DBDraft 里预览、勾选后才会应用。校验失败会返回原因，请修正后重新提交。',
        inputSchema: {
            type: 'object',
            properties: {
                summary: { type: 'string', description: '一句话说明这批变更' },
                changes: {
                    type: 'array',
                    minItems: 1,
                    items: {
                        type: 'object',
                        properties: {
                            action: {
                                type: 'string',
                                enum: [
                                    'create_table',
                                    'drop_table',
                                    'update_table',
                                    'add_field',
                                    'update_field',
                                    'drop_field',
                                    'add_index',
                                    'drop_index',
                                    'add_relationship',
                                    'drop_relationship',
                                ],
                            },
                            table: { type: 'string' },
                            schema: { type: 'string' },
                            comment: { type: 'string' },
                            group: { type: 'string' },
                            newName: { type: 'string' },
                            fields: {
                                type: 'array',
                                items: fieldSchema,
                                description: 'create_table 时的字段列表',
                            },
                            indexes: {
                                type: 'array',
                                items: indexSchema,
                                description: 'create_table 时的索引',
                            },
                            field: {
                                description:
                                    'add_field 时为字段定义；update_field / drop_field / add_relationship / drop_relationship 时为字段名（关系里是外键字段）',
                                anyOf: [fieldSchema, { type: 'string' }],
                            },
                            toTable: {
                                type: 'string',
                                description:
                                    'add_relationship 时被引用的表；drop_relationship 时可选，用来缩小范围',
                            },
                            toSchema: { type: 'string' },
                            toField: {
                                type: 'string',
                                description:
                                    'add_relationship 时被引用的字段，不填则用被引用表的主键',
                            },
                            oneToOne: {
                                type: 'boolean',
                                description:
                                    'add_relationship 时为 true 表示一对一，默认多对一',
                            },
                            after: {
                                type: 'string',
                                description: 'add_field 时插在哪个字段后面',
                            },
                            changes: {
                                type: 'object',
                                description:
                                    'update_field 时要改的属性，可含 newName、type、nullable、primaryKey、unique、autoIncrement、default、comment',
                            },
                            index: indexSchema,
                            name: {
                                type: 'string',
                                description:
                                    'drop_index 时的索引名；add_relationship / drop_relationship 时的关系名',
                            },
                        },
                        required: ['action', 'table'],
                    },
                },
            },
            required: ['summary', 'changes'],
        },
    },
    {
        name: 'list_project_files',
        description:
            '列出项目文件夹（.dbm 所在目录）里的文本文件：SQL、Markdown、CSV、代码等，只读。需要用户在项目里允许后才能用；配置和密钥文件不会列出。',
        inputSchema: {
            type: 'object',
            properties: {
                dir: { type: 'string', description: '子目录，相对项目文件夹' },
                keyword: {
                    type: 'string',
                    description: '按路径包含的关键字过滤，如 .sql、mapper',
                },
            },
        },
    },
    {
        name: 'read_project_file',
        description:
            '读取项目文件夹里的一个文本文件（只读），一次最多 2000 行；疑似密钥的内容会被打码。',
        inputSchema: {
            type: 'object',
            properties: {
                path: {
                    type: 'string',
                    description: 'list_project_files 返回的相对路径',
                },
                offset: { type: 'number', description: '从第几行开始，默认 1' },
                limit: { type: 'number', description: '读取多少行，默认 2000' },
            },
            required: ['path'],
        },
    },
    {
        name: 'remember',
        description:
            '把用户确认过、长期有效的项目约定或决定记入项目记忆（保存在 .dbm，随项目共享给同事），例如“金额统一用 decimal(18,2)”“业务表前缀为 biz_”。一次一条、一句话；不要记临时信息、推测，也绝不能记密码、密钥等凭据。',
        inputSchema: {
            type: 'object',
            properties: {
                text: {
                    type: 'string',
                    description: '一句话的约定，500 字以内',
                },
            },
            required: ['text'],
        },
    },
    {
        name: 'search_memory',
        description:
            '按关键词检索本项目的长期记忆和历史对话摘要（以前做过的决定、原因、放弃过的方案）。用户提到“之前、上次、为什么当时”，或要改动以前讨论过的表时先查一下。',
        inputSchema: {
            type: 'object',
            properties: {
                query: {
                    type: 'string',
                    description: '关键词，可以是表名、字段名或主题，空格分隔',
                },
            },
            required: ['query'],
        },
    },
    {
        name: 'search_schema',
        description:
            '在库表地图里按业务说法找表：匹配表名、表注释、字段，以及自动生成或用户整理的业务说明、业务域和业务词（同义词）。返回最相关的表和匹配原因，附主键、时间字段、状态字段、软删除、关系（含推断），以及真实库检查得到的行数量级、ClickHouse 引擎和键、设计与真实库的差异。用户用业务说法（如“会员”“下单记录”“风控规则”）提到表、不确定是哪张表时先用它；只传 domain 时列出该业务域的表。',
        inputSchema: {
            type: 'object',
            properties: {
                query: {
                    type: 'string',
                    description: '业务说法或关键词，空格分隔，中英文都可以',
                },
                domain: {
                    type: 'string',
                    description:
                        '只在这个业务域里找，取消息里库表地图列出的业务域',
                },
                limit: {
                    type: 'number',
                    description: '最多返回几张表，默认 8，最多 20',
                },
            },
        },
    },
    {
        name: 'delegate_to_agent',
        description:
            '把任务委派给用户本机安装的 AI 编程助手（以只读方式运行）：cursor = Cursor CLI，claude = Claude Code，codex = Codex CLI，gemini = Gemini CLI，qwen = Qwen Code。用户点名哪个就用哪个；没点名时用 cursor，不可用再换别的。适合需要第二意见或超出你能力的任务：深度审查一批表结构或 DDL、从用户的代码仓库（MyBatis、JPA、GORM 等）反推表结构、分析复杂业务。调用前系统会弹出确认，用户可能拒绝。它只返回文字结论，要改关系图仍需你整理成 propose_changes。不要为简单问题委派；每次委派是独立的，追问时需带上之前的结果。',
        inputSchema: {
            type: 'object',
            properties: {
                agent: {
                    type: 'string',
                    enum: AGENT_IDS,
                },
                task: {
                    type: 'string',
                    description:
                        '交给对方的完整任务说明：背景、要做什么、期望的输出格式。对方看不到我们的对话。',
                },
                summary: {
                    type: 'string',
                    description: '给用户看的一句话任务摘要',
                },
                tables: {
                    type: 'array',
                    items: { type: 'string' },
                    description:
                        '作为材料附上的表名（会附带完整结构）；不传则附上整个关系图',
                },
                need_repo: {
                    type: 'boolean',
                    description:
                        '任务需要读取用户的代码仓库时为 true，用户会在确认时选择仓库目录',
                },
            },
            required: ['agent', 'task', 'summary'],
        },
    },
];

TOOLS.push(
    {
        name: 'search_skill_market',
        description:
            '在 Skill 市场（DBDraft 官方源和用户添加的来源）里搜索可安装的设计规范，返回名称、说明、适用数据库、来源和安装状态。用户想找、想装某类规范时使用。',
        inputSchema: {
            type: 'object',
            properties: {
                query: {
                    type: 'string',
                    description: '关键词，空格分隔；不传则列出全部',
                },
            },
        },
    },
    {
        name: 'install_skill',
        description:
            '从 Skill 市场安装一个 Skill。系统会弹出确认卡片，用户预览内容并选择装到本机还是本项目，也可能拒绝。安装后从用户的下一条消息起生效，本轮对话里还不能加载它。',
        inputSchema: {
            type: 'object',
            properties: {
                name: {
                    type: 'string',
                    description: 'search_skill_market 返回的 name',
                },
                source: {
                    type: 'string',
                    description:
                        'search_skill_market 返回的 source；同名 Skill 只有一个来源时可以不传',
                },
            },
            required: ['name'],
        },
    },
    {
        name: 'search_plugin_market',
        description:
            '在 DBDraft 官方插件市场里搜索插件，返回名称、说明、适用数据库、提供的工具和安装状态。插件给你增加数据库设计相关的工具（如命名检查、容量估算）。用户想找某类工具或插件时使用。',
        inputSchema: {
            type: 'object',
            properties: {
                query: {
                    type: 'string',
                    description: '关键词，空格分隔；不传则列出全部',
                },
            },
        },
    },
    {
        name: 'install_plugin',
        description:
            '从官方插件市场安装一个插件。系统会弹出确认卡片，用户查看检查结果后决定是否安装，也可能拒绝。安装后从用户的下一条消息起生效，本轮对话里还不能调用它的工具。',
        inputSchema: {
            type: 'object',
            properties: {
                name: {
                    type: 'string',
                    description: 'search_plugin_market 返回的 name',
                },
            },
            required: ['name'],
        },
    }
);

const connectionArg = {
    type: 'string',
    description: 'list_connections 返回的连接名',
};

TOOLS.push(
    {
        name: 'list_connections',
        description:
            '列出本项目里允许 AI 使用的数据库连接：名称、数据库类型、环境（dev 开发 / test 测试 / staging 预发 / prod 生产）、是否只读、默认库，以及查询结果会不会带行数据给你。不含地址和账号。要查真实数据或真实库结构前先调用；没有可用的连接时，告诉用户在“数据库”页的连接设置里勾选“允许 AI 使用”。',
        inputSchema: { type: 'object', properties: {} },
    },
    {
        name: 'get_db_schema',
        description:
            '读取真实数据库的结构（不是关系图）。只传 connection：列出库；再传 database：PostgreSQL 列出模式，其他数据库列出表和视图；PostgreSQL 传 schema：列出该模式的表和视图；传 tables：返回这些表的列（类型、非空、主键、注释）和索引。结果会缓存，库结构刚改过时传 refresh: true。写查询以真实库为准；关系图里有、真实库里没有的字段，提醒用户用“与数据库比较”核对。',
        inputSchema: {
            type: 'object',
            properties: {
                connection: connectionArg,
                database: {
                    type: 'string',
                    description: '库名，不传则用连接的默认库',
                },
                schema: {
                    type: 'string',
                    description: 'PostgreSQL 的模式名',
                },
                tables: {
                    type: 'array',
                    items: { type: 'string' },
                    maxItems: 20,
                    description:
                        '表名，可写 schema.table（PostgreSQL，默认 public）或 database.table（MySQL、ClickHouse）',
                },
                refresh: { type: 'boolean' },
            },
            required: ['connection'],
        },
    },
    {
        name: 'explain_query',
        description:
            '看一条语句在真实库上的执行计划（EXPLAIN，不带 ANALYZE）：只让数据库给出计划，不执行语句，不需要用户确认，也不会改数据，UPDATE、DELETE 也只看计划（ClickHouse 只能看查询）。返回缩进的步骤树：每步的操作、表或索引、估算行数和成本，全表扫描会标出。用户问查询慢不慢、有没有走索引、该加什么索引时先调用；不要为此用 run_query 执行 EXPLAIN ANALYZE。',
        inputSchema: {
            type: 'object',
            properties: {
                connection: connectionArg,
                sql: { type: 'string', description: '一条语句' },
            },
            required: ['connection', 'sql'],
        },
    },
    {
        name: 'run_query',
        description:
            '在允许 AI 使用的连接上执行一条只读查询（SELECT、SHOW、DESCRIBE、不带 ANALYZE 的 EXPLAIN），写语句会被拦截。用户在卡片上确认后才执行（连接开启了自动执行时直接执行），也可能拒绝；结果显示在用户的卡片里。返回给你的默认只有列名、行数和报错，连接开启了“发送样本行”时才带前几行。查明细时加 LIMIT（建议不超过 200 行），统计用聚合。报错时根据错误修正后再调用，不要重复提交相同的语句。',
        inputSchema: {
            type: 'object',
            properties: {
                connection: connectionArg,
                sql: { type: 'string', description: '一条查询语句' },
                summary: {
                    type: 'string',
                    description: '给用户看的一句话，说明这条查询查什么',
                },
            },
            required: ['connection', 'sql', 'summary'],
        },
    },
    {
        name: 'propose_sql',
        description:
            '提交要修改数据或结构的语句（INSERT、UPDATE、DELETE、DDL 等），只生成标明“写入”的卡片，由用户确认两次后执行，你不会收到执行结果。生产连接和只读连接不能提交。修改数据前先用 run_query 确认影响范围；UPDATE、DELETE 要带 WHERE。',
        inputSchema: {
            type: 'object',
            properties: {
                connection: connectionArg,
                sql: {
                    type: 'string',
                    description: '要执行的语句，多条用分号分隔',
                },
                summary: {
                    type: 'string',
                    description:
                        '给用户看的一句话，说明这些语句做什么、影响多少数据',
                },
            },
            required: ['connection', 'sql', 'summary'],
        },
    }
);

/** Tools that may run for minutes; answered as an event stream with keep-alives. */
const LONG_TOOLS = new Set([
    'delegate_to_agent',
    'install_skill',
    'install_plugin',
    'run_query',
]);
const KEEPALIVE_MS = 15000;

const MAX_BODY = 4 * 1024 * 1024;

function createMcpHost({ callTool }) {
    const token = randomBytes(24).toString('hex');
    let server = null;
    let url = null;

    const handleMessage = async (message) => {
        const { id, method, params } = message ?? {};
        const isNotification = id === undefined || id === null;
        const reply = (result) => ({ jsonrpc: '2.0', id, result });
        const fail = (code, text) => ({
            jsonrpc: '2.0',
            id,
            error: { code, message: text },
        });
        if (isNotification) return null;
        switch (method) {
            case 'initialize':
                return reply({
                    protocolVersion: params?.protocolVersion ?? '2025-06-18',
                    capabilities: { tools: { listChanged: false } },
                    serverInfo: { name: 'dbdraft', version: '2.0.0' },
                });
            case 'ping':
                return reply({});
            case 'tools/list':
                return reply({ tools: TOOLS });
            case 'tools/call': {
                const name = params?.name;
                if (!TOOLS.some((t) => t.name === name)) {
                    return fail(-32602, `未知工具：${name}`);
                }
                try {
                    const result = await callTool(
                        name,
                        params?.arguments ?? {}
                    );
                    return reply({
                        content: [{ type: 'text', text: String(result.text) }],
                        isError: !!result.isError,
                    });
                } catch (error) {
                    return reply({
                        content: [
                            {
                                type: 'text',
                                text: `工具执行失败：${error?.message ?? error}`,
                            },
                        ],
                        isError: true,
                    });
                }
            }
            default:
                return fail(-32601, `Method not found: ${method}`);
        }
    };

    const onRequest = async (req, res) => {
        if (req.headers.authorization !== `Bearer ${token}`) {
            res.writeHead(401).end();
            return;
        }
        if (req.method === 'DELETE') {
            res.writeHead(200).end();
            return;
        }
        if (req.method !== 'POST') {
            res.writeHead(405, { allow: 'POST' }).end();
            return;
        }
        let size = 0;
        const chunks = [];
        for await (const chunk of req) {
            size += chunk.length;
            if (size > MAX_BODY) {
                res.writeHead(413).end();
                return;
            }
            chunks.push(chunk);
        }
        let body;
        try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
            res.writeHead(400).end();
            return;
        }
        const batch = Array.isArray(body);
        if (
            !batch &&
            body?.method === 'tools/call' &&
            LONG_TOOLS.has(body?.params?.name) &&
            String(req.headers.accept ?? '').includes('text/event-stream')
        ) {
            res.writeHead(200, {
                'content-type': 'text/event-stream',
                'cache-control': 'no-cache',
            });
            res.write(': start\n\n');
            const keepAlive = setInterval(
                () => res.write(': keep-alive\n\n'),
                KEEPALIVE_MS
            );
            res.on('error', () => {});
            res.on('close', () => clearInterval(keepAlive));
            try {
                const reply = await handleMessage(body);
                res.end(`event: message\ndata: ${JSON.stringify(reply)}\n\n`);
            } finally {
                clearInterval(keepAlive);
            }
            return;
        }
        const replies = (
            await Promise.all((batch ? body : [body]).map(handleMessage))
        ).filter(Boolean);
        if (replies.length === 0) {
            res.writeHead(202).end();
            return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(batch ? replies : replies[0]));
    };

    const start = () =>
        new Promise((resolve, reject) => {
            if (url) {
                resolve({ url, token });
                return;
            }
            server = http.createServer({ requestTimeout: 0 }, (req, res) => {
                onRequest(req, res).catch(() => {
                    if (!res.headersSent) res.writeHead(500);
                    res.end();
                });
            });
            server.once('error', reject);
            server.listen(0, '127.0.0.1', () => {
                url = `http://127.0.0.1:${server.address().port}/mcp`;
                resolve({ url, token });
            });
        });

    const close = () => {
        server?.close();
        server = null;
        url = null;
    };

    return { start, close };
}

module.exports = { createMcpHost, TOOLS };
