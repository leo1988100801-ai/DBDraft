import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    AGENT_TOOLS,
    hasJsonComments,
    legacySkillDir,
    MCP_FORMATS,
    sameCommand,
    SKILL_LOCATIONS,
    type AgentEnv,
} from '../agent-targets';

const cmd = {
    command: 'C:\\DBDraft\\node.exe',
    args: ['C:\\DBDraft\\dbdraft.cjs', 'mcp'],
};

const env = (platform: string, existing: string[] = []): AgentEnv => {
    const p = platform === 'win32' ? path.win32 : path.posix;
    const home = platform === 'win32' ? 'C:\\Users\\u' : '/home/u';
    return {
        home,
        appData: platform === 'win32' ? 'C:\\Users\\u\\AppData\\Roaming' : '',
        platform,
        join: (...parts) => p.join(...parts),
        exists: (f) => existing.includes(f),
    };
};

describe('Agent 工具：位置', () => {
    it('Skill 装在通用位置和 Claude Code 的位置，旧的 Cursor 位置单独列出', () => {
        const e = env('linux');
        expect(SKILL_LOCATIONS.map((s) => s.dir(e))).toEqual([
            '/home/u/.agents/skills/dbdraft',
            '/home/u/.claude/skills/dbdraft',
        ]);
        expect(legacySkillDir(e)).toBe('/home/u/.cursor/skills/dbdraft');
    });

    it('各工具的 MCP 配置文件按系统给出', () => {
        const files = (e: AgentEnv) =>
            Object.fromEntries(AGENT_TOOLS.map((t) => [t.id, t.file(e)]));
        expect(files(env('win32'))).toEqual({
            cursor: 'C:\\Users\\u\\.cursor\\mcp.json',
            'claude-code': 'C:\\Users\\u\\.claude.json',
            codex: 'C:\\Users\\u\\.codex\\config.toml',
            vscode: 'C:\\Users\\u\\.copilot\\mcp-config.json',
            gemini: 'C:\\Users\\u\\.gemini\\settings.json',
            opencode: 'C:\\Users\\u\\.config\\opencode\\opencode.json',
            kimi: 'C:\\Users\\u\\.kimi\\mcp.json',
            'claude-desktop':
                'C:\\Users\\u\\AppData\\Roaming\\Claude\\claude_desktop_config.json',
        });
        const mac = files(env('darwin'));
        expect(mac['claude-desktop']).toBe(
            '/home/u/Library/Application Support/Claude/claude_desktop_config.json'
        );
        const jsonc = '/home/u/.config/opencode/opencode.jsonc';
        expect(files(env('linux', [jsonc])).opencode).toBe(jsonc);
        expect(files({ ...env('linux'), codexHome: '/opt/codex' }).codex).toBe(
            '/opt/codex/config.toml'
        );
    });
});

describe('Agent 工具：JSON 配置', () => {
    const f = MCP_FORMATS.json;

    it('只加入、更新或删除 dbdraft 一项，保留其他条目、顶层字段、自己加的字段和换行符', () => {
        const text =
            '{\r\n  "mcpServers": {\r\n    "other": { "url": "http://x" }\r\n  },\r\n  "projects": { "a": 1 }\r\n}\r\n';
        const added = f.write(text, cmd, { type: 'stdio' });
        expect(added).not.toMatch(/[^\r]\n/);
        const config = JSON.parse(added);
        expect(config.projects).toEqual({ a: 1 });
        expect(config.mcpServers.other).toEqual({ url: 'http://x' });
        expect(config.mcpServers.dbdraft).toEqual({ type: 'stdio', ...cmd });
        expect(f.read(added).entry).toEqual(cmd);

        const withEnv = JSON.stringify({
            mcpServers: {
                dbdraft: { command: 'old', args: [], env: { A: '1' } },
            },
        });
        expect(f.read(withEnv).entry).toEqual({ command: 'old', args: [] });
        expect(JSON.parse(f.write(withEnv, cmd)).mcpServers.dbdraft).toEqual({
            ...cmd,
            env: { A: '1' },
        });

        const removed = JSON.parse(f.write(added, null));
        expect(removed.mcpServers).toEqual({ other: { url: 'http://x' } });
        expect(removed.projects).toEqual({ a: 1 });
    });

    it('文件不存在或为空时新建；格式不对时给出原因，不改动', () => {
        expect(f.read(undefined)).toEqual({ entry: null });
        expect(JSON.parse(f.write(undefined, cmd))).toEqual({
            mcpServers: { dbdraft: cmd },
        });
        expect(f.read('{ "mcpServers": {').problem).toBe('不是合法的 JSON');
        expect(f.read('{ // 注释\n}').problem).toBe(
            '文件里有注释，不是标准 JSON'
        );
        expect(f.read('[]').problem).toBe('内容不是 JSON 对象');
        expect(f.read('{"mcpServers": []}').problem).toBe(
            'mcpServers 不是对象'
        );
    });

    it('判断注释时跳过字符串里的斜杠', () => {
        expect(hasJsonComments('{"url": "http://x"}')).toBe(false);
        expect(hasJsonComments('{"a": "\\"//"}')).toBe(false);
        expect(hasJsonComments('{"a": 1 /* x */}')).toBe(true);
    });

    it('比较命令是否与当前一致', () => {
        expect(sameCommand(null, cmd)).toBe(false);
        expect(sameCommand({ ...cmd }, cmd)).toBe(true);
        expect(sameCommand({ command: cmd.command, args: ['mcp'] }, cmd)).toBe(
            false
        );
    });
});

describe('Agent 工具：Codex 的 config.toml', () => {
    const f = MCP_FORMATS.toml;
    const base = [
        'model = "gpt-5"',
        '',
        '[mcp_servers.other]',
        'command = "npx"',
        'args = ["-y", "x"]',
        '',
    ].join('\r\n');

    it('在末尾加入一段，保留原有内容和换行符，能读回命令', () => {
        const added = f.write(base, cmd);
        expect(added.startsWith(base)).toBe(true);
        expect(added).not.toMatch(/[^\r]\n/);
        expect(added).toContain(
            '[mcp_servers.dbdraft]\r\ncommand = "C:\\\\DBDraft\\\\node.exe"\r\nargs = ["C:\\\\DBDraft\\\\dbdraft.cjs", "mcp"]\r\n'
        );
        expect(f.read(added).entry).toEqual(cmd);
        expect(f.read(base).entry).toBeNull();
        expect(f.write(added, null)).toBe(base);
    });

    it('更新时原地替换主表，保留子表；删除时连子表一起删', () => {
        const text = [
            '[mcp_servers.dbdraft]',
            "command = 'old.exe'",
            "args = ['a',",
            "  'mcp']",
            '',
            '[mcp_servers.dbdraft.env]',
            'A = "1"',
            '',
            '[profile]',
            'x = 1',
            '',
        ].join('\n');
        expect(f.read(text).entry).toEqual({
            command: 'old.exe',
            args: ['a', 'mcp'],
        });
        const updated = f.write(text, cmd);
        expect(updated).toContain('[mcp_servers.dbdraft.env]\nA = "1"');
        expect(updated).not.toContain('old.exe');
        expect(f.read(updated).entry).toEqual(cmd);
        expect(f.write(updated, null)).toBe('[profile]\nx = 1\n');
    });

    it('内联写法不自动修改', () => {
        expect(
            f.read('mcp_servers = { dbdraft = { command = "x" } }').problem
        ).toBeTruthy();
        expect(
            f.read('mcp_servers.dbdraft.command = "x"').problem
        ).toBeTruthy();
        expect(
            f.read('[mcp_servers]\ndbdraft = { command = "x" }').problem
        ).toBeTruthy();
        expect(
            f.read('[mcp_servers]\nother = { command = "x" }').problem
        ).toBeUndefined();
    });

    it('文件不存在时新建', () => {
        expect(f.write(undefined, cmd)).toBe(`${f.snippet(cmd)}\n`);
    });
});

describe('Agent 工具：OpenCode', () => {
    const f = MCP_FORMATS.opencode;

    it('新版写在 mcp.servers 下', () => {
        const text = JSON.stringify({
            $schema: 'https://opencode.ai/config.json',
            mcp: { servers: { other: { type: 'remote', url: 'http://x' } } },
        });
        const added = JSON.parse(f.write(text, cmd));
        expect(added.mcp.servers.other).toEqual({
            type: 'remote',
            url: 'http://x',
        });
        expect(added.mcp.servers.dbdraft).toEqual({
            type: 'local',
            command: [cmd.command, ...cmd.args],
        });
        expect(f.read(JSON.stringify(added)).entry).toEqual(cmd);
        expect(JSON.parse(f.write(JSON.stringify(added), null))).toEqual(
            JSON.parse(text)
        );
    });

    it('旧版直接写在 mcp 下', () => {
        const text = JSON.stringify({
            mcp: { other: { type: 'local', command: ['x'] } },
        });
        const added = JSON.parse(f.write(text, cmd));
        expect(added.mcp.dbdraft).toEqual({
            type: 'local',
            command: [cmd.command, ...cmd.args],
            enabled: true,
        });
        expect(f.read(JSON.stringify(added)).entry).toEqual(cmd);
    });

    it('判断不了写法或带注释时不自动修改', () => {
        expect(f.read(undefined).problem).toMatch('判断不了');
        expect(f.read('{"theme": "x"}').problem).toMatch('判断不了');
        expect(f.read('{"mcp": {}}').problem).toMatch('判断不了');
        expect(f.read('{ // x\n "mcp": { "servers": {} } }').problem).toMatch(
            '注释'
        );
        expect(f.read('{"mcp": {"servers": {}}}').problem).toBeUndefined();
    });
});
