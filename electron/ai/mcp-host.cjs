const http = require('node:http');
const { randomBytes } = require('node:crypto');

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
];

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
            server = http.createServer((req, res) => {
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
