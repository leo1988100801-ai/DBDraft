// db-table 与 db-index 互相引用，必须先加载 db-table，否则表的校验规则里索引部分是空的。
import '@/lib/domain/db-table';
import { agentConfig } from './agent-commands';
import { CliError, EXIT, parseArgs } from './args';
import {
    GLOBAL_OPTIONS,
    PROJECT_COMMANDS,
    type CliCommand,
    type CliOutput,
} from './commands';
import {
    commandSpec,
    EXIT_CODES,
    LIMITS,
    renderCommandHelp,
    renderGuide,
    renderHelp,
    renderSkill,
    WORKFLOW,
} from './help';
import type { CliHost } from './host';
import {
    createMcpSession,
    MCP_OPTIONS,
    MCP_TOOL_NAMES,
    parseMcpArgs,
} from './mcp';
import { loadProject, projectConnections, type LoadedProject } from './project';
import { renderCliReference, renderMcpReference } from './reference';

export type { CliHost } from './host';
export { secretEnvName } from './project';
export { renderSkill, SKILL_VERSION_MARK } from './help';
export {
    AGENT_TOOLS,
    findTool,
    legacySkillDir,
    MCP_FORMATS,
    sameCommand,
    SKILL_LOCATIONS,
} from './agent-targets';

export interface CliResult {
    code: number;
    stdout: string;
    stderr: string;
}

const capabilities: CliCommand = {
    name: 'capabilities',
    summary:
        '输出 JSON 格式的能力说明：命令、参数、输出格式、限制和当前项目的连接（给 Agent 读）',
    output: '{ name, version, commands, globalOptions, workflow, limits, exitCodes, project? }',
    examples: ['dbdraft capabilities --project 订单.dbm'],
    run: ({ host, options }) => {
        let project: { file: string; connections: unknown[] } | undefined;
        try {
            const p = loadProject(host, options.project);
            project = {
                file: p.path,
                connections: projectConnections(host, p),
            };
        } catch {
            project = undefined;
        }
        return {
            data: {
                name: 'dbdraft',
                version: host.version,
                commands: ALL_COMMANDS.map(commandSpec),
                globalOptions: GLOBAL_OPTIONS.map((o) => ({
                    name: `--${o.name}`,
                    ...(o.value ? { value: o.value } : { flag: true }),
                    description: o.description,
                })),
                workflow: WORKFLOW,
                limits: LIMITS,
                exitCodes: Object.fromEntries(EXIT_CODES),
                ...(project ? { project } : {}),
            },
        };
    },
};

const guide: CliCommand = {
    name: 'guide',
    summary:
        '输出给 Agent 看的使用说明（Markdown）：能做什么、典型流程、限制和示例',
    output: 'Markdown 文本',
    examples: ['dbdraft guide'],
    run: ({ host }) => {
        const text = renderGuide(host.version, ALL_COMMANDS);
        return { data: text, text };
    },
};

const skill: CliCommand = {
    name: 'skill',
    summary:
        '输出给 Cursor 等 Agent 工具用的 Skill（SKILL.md）：什么时候用 DBDraft、怎么找到项目、MCP 工具和命令的对照、限制',
    output: 'Markdown 文本（带 SKILL.md 的头部信息）',
    examples: ['dbdraft skill'],
    run: ({ host }) => {
        const text = renderSkill(host.version);
        return { data: text, text };
    },
};

const help: CliCommand = {
    name: 'help',
    summary: '显示帮助；dbdraft help <命令> 显示这条命令的说明',
    args: [{ name: '命令', description: '要查看的命令' }],
    output: '文本',
    examples: ['dbdraft help', 'dbdraft help table'],
    run: ({ host, positionals }) => {
        const name = positionals[0];
        if (!name) {
            const text = renderHelp(host.version, ALL_COMMANDS);
            return { data: text, text };
        }
        const command = ALL_COMMANDS.find((c) => c.name === name);
        if (!command) {
            throw new CliError(`没有这条命令：${name}`, EXIT.USAGE);
        }
        const text = renderCommandHelp(command);
        return { data: text, text };
    },
};

const mcp: CliCommand = {
    name: 'mcp',
    summary: `以 MCP 服务运行（标准输入输出；--http 时为 HTTP 方式，给远程的 Agent 用），给 Cursor、Claude Code 等 Agent 调用；工具：${MCP_TOOL_NAMES.join('、')}`,
    options: MCP_OPTIONS.filter((o) => o.name !== 'project'),
    project: true,
    output: 'MCP 协议消息（JSON-RPC），不是命令输出',
    examples: [
        'dbdraft mcp --project D:/项目/订单.dbm',
        'Cursor 的 .cursor/mcp.json：{ "mcpServers": { "dbdraft": { "command": "dbdraft", "args": ["mcp", "--project", "D:/项目/订单.dbm"] } } }',
        'DBDRAFT_MCP_TOKEN=<令牌> dbdraft mcp --http --dir /srv/dbdraft/projects --port 8765',
        '远程时 Cursor 的 .cursor/mcp.json：{ "mcpServers": { "dbdraft": { "url": "https://<服务器域名>/mcp", "headers": { "Authorization": "Bearer ${env:DBDRAFT_MCP_TOKEN}" } } } }',
    ],
    run: () => {
        throw new CliError(
            'dbdraft mcp 要由 Agent 作为 MCP 服务启动，不能和其他命令一样直接执行',
            EXIT.USAGE
        );
    },
};

const ALL_COMMANDS: CliCommand[] = [
    ...PROJECT_COMMANDS,
    mcp,
    capabilities,
    guide,
    skill,
    agentConfig,
    help,
];

/** docs/help 下由定义生成的调用文档。 */
export const renderReferences = () => ({
    cli: renderCliReference(ALL_COMMANDS),
    mcp: renderMcpReference(),
});
export { mergeAgentTable } from './reference';

const isText = (data: unknown) => typeof data === 'string';

const render = (output: CliOutput, format: string) => {
    if (isText(output.data)) return `${String(output.data)}\n`;
    if (format === 'table' && output.text !== undefined) {
        return `${output.text}\n`;
    }
    return `${JSON.stringify(output.data, null, 2)}\n`;
};

/** dbdraft mcp 的会话：工具最终都转成 runCli 执行。参数有误时抛出 CliError。 */
export const startMcp = (args: string[], host: CliHost) =>
    createMcpSession(args, host, runCli);

/** dbdraft mcp 的参数（主机据此决定用标准输入输出还是 HTTP）。参数有误时抛出 CliError。 */
export const mcpOptions = (args: string[], host: CliHost) =>
    parseMcpArgs(args, host);

/** 执行一条命令，返回要写到标准输出、标准错误的内容和退出码。 */
export const runCli = async (
    argv: string[],
    host: CliHost
): Promise<CliResult> => {
    const [name, ...rest] = argv;
    try {
        if (!name || name === '--help' || name === '-h') {
            return {
                code: EXIT.OK,
                stdout: `${renderHelp(host.version, ALL_COMMANDS)}\n`,
                stderr: '',
            };
        }
        if (name === '--version' || name === 'version') {
            return { code: EXIT.OK, stdout: `${host.version}\n`, stderr: '' };
        }
        const command = ALL_COMMANDS.find((c) => c.name === name);
        if (!command) {
            throw new CliError(
                `没有这条命令：${name}。用 dbdraft --help 查看全部命令`,
                EXIT.USAGE
            );
        }
        const { positionals, options } = parseArgs(rest, [
            ...GLOBAL_OPTIONS,
            ...(command.options ?? []),
        ]);
        if (options.help) {
            return {
                code: EXIT.OK,
                stdout: `${renderCommandHelp(command)}\n`,
                stderr: '',
            };
        }
        let loaded: LoadedProject | undefined;
        const output = await command.run({
            host,
            positionals,
            options,
            project: () => (loaded ??= loadProject(host, options.project)),
        });
        const format =
            typeof options.format === 'string' ? options.format : 'json';
        return {
            code: output.code ?? EXIT.OK,
            stdout: render(output, format),
            stderr: '',
        };
    } catch (error) {
        if (error instanceof CliError) {
            return {
                code: error.code,
                stdout: '',
                stderr: `错误：${error.message}\n`,
            };
        }
        // 主进程的报错可以带 exitCode（如只读检查没通过时为 3）。
        const exitCode = (error as { exitCode?: unknown })?.exitCode;
        return {
            code: typeof exitCode === 'number' ? exitCode : EXIT.ERROR,
            stdout: '',
            stderr: `错误：${error instanceof Error ? error.message : String(error)}\n`,
        };
    }
};
