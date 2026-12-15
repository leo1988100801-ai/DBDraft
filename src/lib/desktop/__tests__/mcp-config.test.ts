import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const {
    parseMcpConfig,
    withServer,
    withoutServer,
    serializeMcpConfig,
    sameEntry,
} = require('../../../../electron/cli/mcp-config.cjs');

const entry = {
    command: 'C:\\DBDraft\\node.exe',
    args: ['dbdraft.cjs', 'mcp'],
};

describe('安装到 Agent 工具：mcp.json', () => {
    it('只加入或替换 dbdraft 一项，其他条目和顶层字段不变', () => {
        const text =
            '{\r\n  "mcpServers": {\r\n    "other": { "url": "http://x", "headers": { "a": "1" } }\r\n  },\r\n  "extra": true\r\n}\r\n';
        const { config } = parseMcpConfig(text);
        const added = withServer(config, 'dbdraft', entry);
        expect(added.mcpServers.other).toEqual(config.mcpServers.other);
        expect(added.extra).toBe(true);
        expect(added.mcpServers.dbdraft).toEqual(entry);
        const out = serializeMcpConfig(added, text);
        expect(out).not.toMatch(/[^\r]\n/);
        expect(JSON.parse(out)).toEqual(added);

        const removed = withoutServer(parseMcpConfig(out).config, 'dbdraft');
        expect(removed).toEqual({ ...config });
    });

    it('文件为空时当作空配置；解析不了或格式不对时给出原因', () => {
        expect(parseMcpConfig('')).toEqual({ config: {} });
        expect(parseMcpConfig('  \n')).toEqual({ config: {} });
        expect(parseMcpConfig('{ "mcpServers": { ').error).toBe(
            '不是合法的 JSON'
        );
        expect(parseMcpConfig('[]').error).toBe('内容不是 JSON 对象');
        expect(parseMcpConfig('{"mcpServers": []}').error).toBe(
            'mcpServers 不是对象'
        );
        expect(withServer({}, 'dbdraft', entry)).toEqual({
            mcpServers: { dbdraft: entry },
        });
    });

    it('判断已有条目是否与当前的命令一致', () => {
        expect(sameEntry(undefined, entry)).toBe(false);
        expect(sameEntry({ ...entry }, entry)).toBe(true);
        expect(
            sameEntry(
                { command: entry.command, args: ['old.cjs', 'mcp'] },
                entry
            )
        ).toBe(false);
    });
});
