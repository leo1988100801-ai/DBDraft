// 各 Agent 工具的 Skill 位置和 MCP 配置格式。安装对话框和 dbdraft agent-config 共用。
// 只增删名为 dbdraft 的一项，其他内容原样保留；格式判断不了时不改动，给出要手动粘贴的内容。

export const SERVER_NAME = 'dbdraft';

export interface McpCommand {
    command: string;
    args: string[];
}

/** 计算路径用的本机信息，由调用方传入（测试时换成临时目录）。 */
export interface AgentEnv {
    home: string;
    /** Windows 的 %APPDATA% */
    appData: string;
    platform: string;
    codexHome?: string;
    copilotHome?: string;
    join: (...parts: string[]) => string;
    exists: (path: string) => boolean;
}

export interface SkillLocation {
    id: 'agents' | 'claude';
    label: string;
    /** 会读这个位置的工具 */
    readers: string;
    dir: (env: AgentEnv) => string;
}

export const SKILL_LOCATIONS: SkillLocation[] = [
    {
        id: 'agents',
        label: '通用位置',
        readers: 'Cursor、Codex、VS Code、Gemini 命令行、OpenCode、Kimi Code',
        dir: (e) => e.join(e.home, '.agents', 'skills', SERVER_NAME),
    },
    {
        id: 'claude',
        label: 'Claude Code',
        readers: 'Claude Code',
        dir: (e) => e.join(e.home, '.claude', 'skills', SERVER_NAME),
    },
];

/** 3.0.0-beta.4 时装到 Cursor 的位置，和通用位置重复，安装通用位置时迁走。 */
export const legacySkillDir = (e: AgentEnv) =>
    e.join(e.home, '.cursor', 'skills', SERVER_NAME);

export type McpFormatId = 'json' | 'toml' | 'opencode';

export interface AgentTool {
    id: string;
    label: string;
    format: McpFormatId;
    file: (env: AgentEnv) => string;
    /** 其中任意一个存在就算本机装了这个工具 */
    detect: (env: AgentEnv) => string[];
    /** 写进 JSON 条目的额外字段 */
    extra?: Record<string, unknown>;
}

const codexDir = (e: AgentEnv) => e.codexHome || e.join(e.home, '.codex');
const copilotDir = (e: AgentEnv) => e.copilotHome || e.join(e.home, '.copilot');
const vscodeUserDir = (e: AgentEnv) =>
    e.platform === 'win32'
        ? e.join(e.appData, 'Code', 'User')
        : e.platform === 'darwin'
          ? e.join(e.home, 'Library', 'Application Support', 'Code', 'User')
          : e.join(e.home, '.config', 'Code', 'User');
const claudeDesktopDir = (e: AgentEnv) =>
    e.platform === 'win32'
        ? e.join(e.appData, 'Claude')
        : e.platform === 'darwin'
          ? e.join(e.home, 'Library', 'Application Support', 'Claude')
          : e.join(e.home, '.config', 'Claude');
const opencodeDir = (e: AgentEnv) => e.join(e.home, '.config', 'opencode');

export const AGENT_TOOLS: AgentTool[] = [
    {
        id: 'cursor',
        label: 'Cursor',
        format: 'json',
        file: (e) => e.join(e.home, '.cursor', 'mcp.json'),
        detect: (e) => [e.join(e.home, '.cursor')],
    },
    {
        id: 'claude-code',
        label: 'Claude Code',
        format: 'json',
        file: (e) => e.join(e.home, '.claude.json'),
        detect: (e) => [
            e.join(e.home, '.claude'),
            e.join(e.home, '.claude.json'),
        ],
        extra: { type: 'stdio' },
    },
    {
        id: 'codex',
        label: 'Codex',
        format: 'toml',
        file: (e) => e.join(codexDir(e), 'config.toml'),
        detect: (e) => [codexDir(e)],
    },
    {
        id: 'vscode',
        label: 'VS Code（Copilot）',
        format: 'json',
        file: (e) => e.join(copilotDir(e), 'mcp-config.json'),
        detect: (e) => [copilotDir(e), vscodeUserDir(e)],
    },
    {
        id: 'gemini',
        label: 'Gemini 命令行',
        format: 'json',
        file: (e) => e.join(e.home, '.gemini', 'settings.json'),
        detect: (e) => [e.join(e.home, '.gemini')],
    },
    {
        id: 'opencode',
        label: 'OpenCode',
        format: 'opencode',
        file: (e) => {
            const jsonc = e.join(opencodeDir(e), 'opencode.jsonc');
            return e.exists(jsonc)
                ? jsonc
                : e.join(opencodeDir(e), 'opencode.json');
        },
        detect: (e) => [opencodeDir(e)],
    },
    {
        id: 'kimi',
        label: 'Kimi Code',
        format: 'json',
        file: (e) => e.join(e.home, '.kimi', 'mcp.json'),
        detect: (e) => [e.join(e.home, '.kimi')],
    },
    {
        id: 'claude-desktop',
        label: 'Claude 桌面版',
        format: 'json',
        file: (e) => e.join(claudeDesktopDir(e), 'claude_desktop_config.json'),
        detect: (e) => [claudeDesktopDir(e)],
    },
];

export const findTool = (id: string) => AGENT_TOOLS.find((t) => t.id === id);

/** 读到的 dbdraft 一项：entry 为 null 表示没有；problem 表示不能自动修改的原因。 */
export interface McpReadResult {
    entry: McpCommand | null;
    problem?: string;
}

export interface McpFormat {
    read: (text: string | undefined) => McpReadResult;
    /** cmd 为 null 时删除这一项。只在 read 没有 problem 时调用。 */
    write: (
        text: string | undefined,
        cmd: McpCommand | null,
        extra?: Record<string, unknown>
    ) => string;
    /** 手动配置时要粘贴的内容 */
    snippet: (cmd: McpCommand, extra?: Record<string, unknown>) => string;
}

export const sameCommand = (a: McpCommand | null, b: McpCommand) =>
    !!a &&
    a.command === b.command &&
    JSON.stringify(a.args) === JSON.stringify(b.args);

const eolOf = (text: string | undefined) =>
    text?.includes('\r\n') ? '\r\n' : '\n';

type JsonObject = Record<string, unknown>;
const isObject = (v: unknown): v is JsonObject =>
    !!v && typeof v === 'object' && !Array.isArray(v);

const toJson = (value: unknown, previous: string | undefined) => {
    const eol = eolOf(previous);
    return `${JSON.stringify(value, null, 2).replace(/\n/g, eol)}${eol}`;
};

const toCommand = (v: unknown): McpCommand | null => {
    if (!isObject(v)) return null;
    if (Array.isArray(v.command)) {
        const [command, ...args] = v.command.map(String);
        return command ? { command, args } : null;
    }
    if (typeof v.command !== 'string') return null;
    return {
        command: v.command,
        args: Array.isArray(v.args) ? v.args.map(String) : [],
    };
};

/** 解析 JSON 配置；空文本当作空对象。 */
export const parseJsonConfig = (
    text: string | undefined
): { config: JsonObject } | { error: string } => {
    if (!text || !text.trim()) return { config: {} };
    let config: unknown;
    try {
        config = JSON.parse(text);
    } catch {
        return {
            error: hasJsonComments(text)
                ? '文件里有注释，不是标准 JSON'
                : '不是合法的 JSON',
        };
    }
    return isObject(config) ? { config } : { error: '内容不是 JSON 对象' };
};

/** 字符串以外有没有 // 或 /* 注释（JSONC）。 */
export const hasJsonComments = (text: string) => {
    let inString = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (inString) {
            if (c === '\\') i++;
            else if (c === '"') inString = false;
        } else if (c === '"') {
            inString = true;
        } else if (c === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
            return true;
        }
    }
    return false;
};

const jsonFormat: McpFormat = {
    read: (text) => {
        const parsed = parseJsonConfig(text);
        if ('error' in parsed) return { entry: null, problem: parsed.error };
        const servers = parsed.config.mcpServers;
        if (servers !== undefined && !isObject(servers)) {
            return { entry: null, problem: 'mcpServers 不是对象' };
        }
        return { entry: toCommand(servers?.[SERVER_NAME]) };
    },
    write: (text, cmd, extra) => {
        const parsed = parseJsonConfig(text);
        const config = 'config' in parsed ? parsed.config : {};
        const servers = isObject(config.mcpServers)
            ? { ...config.mcpServers }
            : {};
        if (cmd) {
            const old = isObject(servers[SERVER_NAME])
                ? servers[SERVER_NAME]
                : {};
            servers[SERVER_NAME] = { ...old, ...extra, ...cmd };
        } else {
            delete servers[SERVER_NAME];
        }
        return toJson({ ...config, mcpServers: servers }, text);
    },
    snippet: (cmd, extra) =>
        JSON.stringify(
            { mcpServers: { [SERVER_NAME]: { ...extra, ...cmd } } },
            null,
            2
        ),
};

// OpenCode：新版放在 mcp.servers 下，旧版直接放在 mcp 下，两种写法互不兼容。
const OPENCODE_UNKNOWN =
    '判断不了 OpenCode 用的是哪种写法（新版放在 mcp.servers 下，旧版直接放在 mcp 下）';

const opencodeVersion = (mcp: unknown): 'v2' | 'v1' | null => {
    if (!isObject(mcp)) return null;
    if (isObject(mcp.servers)) return 'v2';
    const servers = Object.values(mcp).filter(isObject);
    return servers.length > 0 &&
        servers.every((s) => s.type === 'local' || s.type === 'remote')
        ? 'v1'
        : null;
};

const opencodeEntry = (cmd: McpCommand) => ({
    type: 'local',
    command: [cmd.command, ...cmd.args],
});

const opencodeFormat: McpFormat = {
    read: (text) => {
        if (text && hasJsonComments(text)) {
            return { entry: null, problem: '文件里有注释，不能自动修改' };
        }
        const parsed = parseJsonConfig(text);
        if ('error' in parsed) return { entry: null, problem: parsed.error };
        const version = opencodeVersion(parsed.config.mcp);
        if (!version) return { entry: null, problem: OPENCODE_UNKNOWN };
        const mcp = parsed.config.mcp as JsonObject;
        const servers = version === 'v2' ? (mcp.servers as JsonObject) : mcp;
        return { entry: toCommand(servers[SERVER_NAME]) };
    },
    write: (text, cmd) => {
        const parsed = parseJsonConfig(text);
        const config = 'config' in parsed ? parsed.config : {};
        const version = opencodeVersion(config.mcp) ?? 'v2';
        const mcp = isObject(config.mcp) ? { ...config.mcp } : {};
        const servers =
            version === 'v2'
                ? { ...(isObject(mcp.servers) ? mcp.servers : {}) }
                : mcp;
        if (cmd) {
            const old = isObject(servers[SERVER_NAME])
                ? servers[SERVER_NAME]
                : {};
            servers[SERVER_NAME] = {
                ...old,
                ...opencodeEntry(cmd),
                ...(version === 'v1' ? { enabled: true } : {}),
            };
        } else {
            delete servers[SERVER_NAME];
        }
        if (version === 'v2') mcp.servers = servers;
        return toJson({ ...config, mcp }, text);
    },
    snippet: (cmd) =>
        JSON.stringify(
            { mcp: { servers: { [SERVER_NAME]: opencodeEntry(cmd) } } },
            null,
            2
        ),
};

// Codex 的 config.toml：只增删 [mcp_servers.dbdraft] 这一段文本，不重写整个文件。
const KEY = `(?:${SERVER_NAME}|"${SERVER_NAME}"|'${SERVER_NAME}')`;
const MAIN_HEADER = new RegExp(
    `^\\s*\\[\\s*mcp_servers\\s*\\.\\s*${KEY}\\s*\\]\\s*(#.*)?$`
);
const SUB_HEADER = new RegExp(
    `^\\s*\\[\\s*mcp_servers\\s*\\.\\s*${KEY}\\s*\\.`
);
const ANY_HEADER = /^\s*\[/;

const tomlString = (s: string) => JSON.stringify(s);
const parseTomlStrings = (s: string) =>
    [...s.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((m) =>
        m[1] !== undefined ? (JSON.parse(`"${m[1]}"`) as string) : m[2]
    );

/** 按行找出 dbdraft 的主表和子表（如 [mcp_servers.dbdraft.env]）各占哪些行。 */
const tomlBlocks = (lines: string[]) => {
    const main: number[] = [];
    const sub: number[] = [];
    let current: number[] | null = null;
    lines.forEach((line, i) => {
        if (ANY_HEADER.test(line)) {
            current = MAIN_HEADER.test(line)
                ? main
                : SUB_HEADER.test(line)
                  ? sub
                  : null;
        }
        current?.push(i);
    });
    return { main, sub };
};

const tomlProblem = (text: string) => {
    if (/^\s*mcp_servers\s*=/m.test(text)) {
        return 'mcp_servers 用的是内联写法，不能自动修改';
    }
    if (
        new RegExp(`^\\s*mcp_servers\\s*\\.\\s*${KEY}\\s*\\.`, 'm').test(text)
    ) {
        return 'dbdraft 用的是点号键写法，不能自动修改';
    }
    const lines = text.split(/\r?\n/);
    const start = lines.findIndex((l) => /^\s*\[\s*mcp_servers\s*\]/.test(l));
    if (start >= 0) {
        for (let i = start + 1; i < lines.length; i++) {
            if (ANY_HEADER.test(lines[i])) break;
            if (new RegExp(`^\\s*${KEY}\\s*=`).test(lines[i])) {
                return '[mcp_servers] 里的 dbdraft 用的是内联写法，不能自动修改';
            }
        }
    }
    return undefined;
};

const tomlBlock = (cmd: McpCommand) => [
    `[mcp_servers.${SERVER_NAME}]`,
    `command = ${tomlString(cmd.command)}`,
    `args = [${cmd.args.map(tomlString).join(', ')}]`,
];

const tomlFormat: McpFormat = {
    read: (text) => {
        if (!text) return { entry: null };
        const problem = tomlProblem(text);
        if (problem) return { entry: null, problem };
        const lines = text.split(/\r?\n/);
        const { main } = tomlBlocks(lines);
        if (!main.length) return { entry: null };
        const body = main.map((i) => lines[i]).join('\n');
        const command = body.match(/^\s*command\s*=\s*(.+)$/m)?.[1];
        const args = body.match(/^\s*args\s*=\s*\[([\s\S]*?)\]/m)?.[1];
        const commandValue = command ? parseTomlStrings(command)[0] : '';
        return {
            entry: {
                command: commandValue ?? '',
                args: args ? parseTomlStrings(args) : [],
            },
        };
    },
    write: (text, cmd) => {
        const eol = eolOf(text);
        const lines = text ? text.split(/\r?\n/) : [];
        if (lines.length && lines[lines.length - 1] === '') lines.pop();
        const { main, sub } = tomlBlocks(lines);
        const drop = new Set(cmd ? main : [...main, ...sub]);
        const insertAt = main.length ? main[0] : -1;
        const out: string[] = [];
        lines.forEach((line, i) => {
            if (i === insertAt && cmd) out.push(...tomlBlock(cmd), '');
            if (!drop.has(i)) out.push(line);
        });
        if (cmd && insertAt < 0) {
            if (out.length && out[out.length - 1].trim() !== '') out.push('');
            out.push(...tomlBlock(cmd));
        }
        while (out.length && out[out.length - 1].trim() === '') out.pop();
        return out.length ? out.join(eol) + eol : '';
    },
    snippet: (cmd) => tomlBlock(cmd).join('\n'),
};

export const MCP_FORMATS: Record<McpFormatId, McpFormat> = {
    json: jsonFormat,
    toml: tomlFormat,
    opencode: opencodeFormat,
};

/** 标准 MCP 配置（mcpServers 格式），不在列表里的工具照这个填。 */
export const standardMcpSnippet = (cmd: McpCommand) => jsonFormat.snippet(cmd);
