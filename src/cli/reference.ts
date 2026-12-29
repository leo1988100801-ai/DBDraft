// 调用文档（docs/help 下的命令行参考、MCP 工具参考和各 Agent 的配置位置表）由命令和工具的定义生成，
// 用 npm run build:cli-docs 更新；单元测试核对文档与代码一致。
import {
    AGENT_TOOLS,
    SKILL_LOCATIONS,
    standardMcpSnippet,
    type AgentEnv,
} from './agent-targets';
import type { CliCommand } from './commands';
import { GLOBAL_OPTIONS } from './commands';
import { EXIT_CODES, LIMITS, usageOf } from './help';
import {
    MCP_DEFAULT_PORT,
    MCP_INSTRUCTIONS,
    MCP_MAX_QUERY_LIMIT,
    MCP_QUERY_LIMIT,
    MCP_REMOTE_SPEC,
    MCP_TOOL_SPECS,
} from './mcp';

const GENERATED =
    '<!-- 本文由 npm run build:cli-docs 根据命令和工具的定义生成，请改代码里的定义，不要直接改本文 -->';

/** Markdown 表格里的单元格：竖线转义，换行换成空格。 */
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
const table = (head: string[], rows: string[][]) => [
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`),
];

const optionName = (o: { name: string; value?: string }) =>
    `\`--${o.name}${o.value ? ` ${o.value}` : ''}\``;

export const renderCliReference = (commands: CliCommand[]) =>
    [
        GENERATED,
        '',
        '# 命令行参考',
        '',
        '每条命令的参数、输出和示例。安装和使用方法见 [命令行和 MCP](./cli.md)。终端里用 `dbdraft <命令> --help` 查看同样的说明，`dbdraft capabilities` 输出 JSON 格式的完整定义。',
        '',
        '## 通用选项',
        '',
        ...table(
            ['选项', '说明'],
            GLOBAL_OPTIONS.map((o) => [optionName(o), o.description])
        ),
        '',
        '## 退出码',
        '',
        ...table(
            ['退出码', '含义'],
            EXIT_CODES.map(([code, text]) => [String(code), text])
        ),
        '',
        '出错时原因写在标准错误里，标准输出为空。',
        '',
        '## 限制',
        '',
        ...LIMITS.map((l) => `- ${l}`),
        '',
        '## 命令',
        '',
        ...table(
            ['命令', '作用'],
            commands.map((c) => [`[\`${c.name}\`](#${c.name})`, c.summary])
        ),
        ...commands.flatMap((c) => [
            '',
            `### ${c.name}`,
            '',
            c.summary,
            '',
            '```text',
            usageOf(c),
            '```',
            ...(c.project
                ? [
                      '',
                      '需要项目文件：不写 `--project` 时使用当前目录里唯一的 `.dbm`。',
                  ]
                : []),
            ...(c.args?.length
                ? [
                      '',
                      ...table(
                          ['参数', '必填', '说明'],
                          c.args.map((a) => [
                              `\`${a.name}${a.variadic ? '...' : ''}\``,
                              a.required ? '是' : '否',
                              a.description,
                          ])
                      ),
                  ]
                : []),
            ...(c.options?.length
                ? [
                      '',
                      ...table(
                          ['选项', '说明'],
                          c.options.map((o) => [
                              optionName(o),
                              o.choices
                                  ? `${o.description}（可选：${o.choices.join('、')}）`
                                  : o.description,
                          ])
                      ),
                  ]
                : []),
            '',
            `输出：\`${c.output}\``,
            '',
            '示例：',
            '',
            '```bash',
            ...c.examples,
            '```',
        ]),
        '',
    ].join('\n');

interface SchemaProperty {
    type?: string;
    description?: string;
    items?: { type?: string };
    enum?: string[];
}

const typeOf = (p: SchemaProperty) =>
    p.type === 'array' ? `${p.items?.type ?? ''}[]` : (p.type ?? '');

const EXAMPLE_COMMAND = {
    command: '<DBDraft 安装目录>/resources/ai-runtime/node/node.exe',
    args: ['<DBDraft 安装目录>/resources/cli/dbdraft.cjs', 'mcp'],
};

export const renderMcpReference = () =>
    [
        GENERATED,
        '',
        '# MCP 工具参考',
        '',
        '`dbdraft mcp` 按 MCP 标准提供工具，本机通过标准输入输出通信（stdio），服务器上也可以用 HTTP 方式给远程的 Agent 用（见[远程方式](#远程方式http)）。各 Agent 工具的接入方法见 [接入 Agent 工具](./agents.md)。',
        '',
        '## 启动',
        '',
        '- `dbdraft mcp`：不绑定项目，每次调用都要传 `project`（`.dbm` 的绝对路径）。一键安装和 `dbdraft agent-config` 给出的都是这种配置。',
        '- `dbdraft mcp --project <项目.dbm>`：固定使用这个项目，调用时可以不传 `project`。',
        '- 配置里的命令建议写完整路径，不依赖 PATH。用 `dbdraft agent-config` 查看本机的写法，例如：',
        '',
        '```json',
        standardMcpSnippet(EXAMPLE_COMMAND),
        '```',
        '',
        '## 远程方式（HTTP）',
        '',
        `服务器上用 \`dbdraft mcp --http --dir <项目目录>\` 启动（服务器版命令行），按 MCP 标准的 Streamable HTTP 提供服务，地址 \`/mcp\`，默认只监听 127.0.0.1:${MCP_DEFAULT_PORT}。部署方法见 [远程 MCP 服务](./remote-mcp.md)。和本机方式的区别：`,
        '',
        '- 每个请求都要带 `Authorization: Bearer <令牌>`；',
        `- 多一个 \`${MCP_REMOTE_SPEC.listProjects.name}\`（${MCP_REMOTE_SPEC.listProjects.title}）：${MCP_REMOTE_SPEC.listProjects.description}`,
        '- `project` 只能写项目名（不能写路径），只能访问 `--dir` 目录里的项目；',
        `- 不提供 ${MCP_REMOTE_SPEC.hidden.map((n) => `\`${n}\``).join('、')}，其他工具去掉 \`out\` 和 \`force\`，结果都在返回内容里，全部只读。`,
        '',
        '连接时会在服务说明后面加上：',
        '',
        `> ${MCP_REMOTE_SPEC.instructions}`,
        '',
        '## 服务说明',
        '',
        '连接时服务会把下面的说明发给 Agent：',
        '',
        ...MCP_INSTRUCTIONS.split('\n').map((l) => `> ${l}`),
        '',
        '## 通用约定',
        '',
        '- 相对路径（如 `out`）按项目文件所在的目录解析；',
        `- \`run_query\` 默认返回 ${MCP_QUERY_LIMIT} 行，最多 ${MCP_MAX_QUERY_LIMIT} 行，全部结果用 \`export_query\` 导出到文件；`,
        '- 工具出错时返回 `isError: true` 和中文的原因，不会断开连接；',
        '- 只读工具标有 `readOnlyHint`，Agent 工具可以据此决定是否需要用户确认。',
        '',
        '## 工具',
        '',
        ...table(
            ['工具', '名称', '只读', '作用'],
            MCP_TOOL_SPECS.map((t) => [
                `[\`${t.name}\`](#${t.name})`,
                t.title,
                t.readOnly ? '是' : '否',
                t.description.split('。')[0],
            ])
        ),
        ...MCP_TOOL_SPECS.flatMap((t) => {
            const schema = t.inputSchema as {
                properties?: Record<string, SchemaProperty>;
                required?: string[];
            };
            const props = Object.entries(schema.properties ?? {});
            return [
                '',
                `### ${t.name}`,
                '',
                `${t.title}${t.readOnly ? '（只读）' : ''}。${t.description}`,
                '',
                ...(props.length
                    ? table(
                          ['参数', '类型', '必填', '说明'],
                          props.map(([name, p]) => [
                              `\`${name}\``,
                              typeOf(p),
                              schema.required?.includes(name) ? '是' : '否',
                              p.enum
                                  ? `${p.description ?? ''}（可选：${p.enum.join('、')}）`
                                  : (p.description ?? ''),
                          ])
                      )
                    : ['没有参数。']),
            ];
        }),
        '',
    ].join('\n');

/** 文档里用的路径：~ 表示用户目录，Windows 的 %APPDATA% 原样写出。 */
const docEnv = (platform: string): AgentEnv => ({
    home: '~',
    appData: '%APPDATA%',
    platform,
    join: (...parts) => parts.join('/'),
    exists: () => false,
});

export const AGENT_TABLE_BEGIN = '<!-- dbdraft:agent-table:begin -->';
export const AGENT_TABLE_END = '<!-- dbdraft:agent-table:end -->';

export const renderAgentTable = () => {
    const win = docEnv('win32');
    const mac = docEnv('darwin');
    const linux = docEnv('linux');
    const skillOf = (id: string) =>
        id === 'claude-code'
            ? `\`${SKILL_LOCATIONS[1].dir(linux)}\``
            : id === 'claude-desktop'
              ? '不支持本机 Skill'
              : `\`${SKILL_LOCATIONS[0].dir(linux)}\``;
    const fileOf = (id: string) => {
        const tool = AGENT_TOOLS.find((t) => t.id === id)!;
        const files = [...new Set([win, mac, linux].map((e) => tool.file(e)))];
        return files.length === 1
            ? `\`${files[0]}\``
            : `Windows \`${tool.file(win).replace(/\//g, '\\')}\`；macOS \`${tool.file(mac)}\`；Linux \`${tool.file(linux)}\``;
    };
    const FORMAT = {
        json: 'JSON，`mcpServers`',
        toml: 'TOML，`[mcp_servers.dbdraft]`',
        opencode: 'JSON，`mcp.servers`（旧版直接放在 `mcp` 下）',
    };
    return [
        AGENT_TABLE_BEGIN,
        ...table(
            ['工具', '名字', 'Skill 位置', 'MCP 配置文件', '格式'],
            AGENT_TOOLS.map((t) => [
                t.label,
                `\`${t.id}\``,
                skillOf(t.id),
                fileOf(t.id),
                FORMAT[t.format],
            ])
        ),
        AGENT_TABLE_END,
    ].join('\n');
};

/** 把 agents.md 里两个标记之间的表格换成最新的。 */
export const mergeAgentTable = (doc: string) => {
    const begin = doc.indexOf(AGENT_TABLE_BEGIN);
    const end = doc.indexOf(AGENT_TABLE_END);
    if (begin < 0 || end < begin) return doc;
    const eol = doc.includes('\r\n') ? '\r\n' : '\n';
    return (
        doc.slice(0, begin) +
        renderAgentTable().replace(/\n/g, eol) +
        doc.slice(end + AGENT_TABLE_END.length)
    );
};
