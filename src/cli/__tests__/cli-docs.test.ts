import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mergeAgentTable, renderReferences } from '../index';
import { AGENT_TOOLS } from '../agent-targets';
import { MCP_TOOL_NAMES } from '../mcp';

const root = path.resolve(__dirname, '../../..');
const read = (name: string) =>
    readFileSync(path.join(root, 'docs/help', name), 'utf8').replace(
        /\r\n/g,
        '\n'
    );

describe('由定义生成的调用文档（不一致时执行 npm run build:electron 或 build:cli-docs）', () => {
    const { cli, mcp } = renderReferences();

    it('命令行参考与命令定义一致', () => {
        expect(read('cli-reference.md')).toBe(cli);
        for (const name of ['query', 'mcp', 'agent-config'])
            expect(cli).toContain(`### ${name}\n`);
    });

    it('MCP 工具参考列出了全部工具', () => {
        expect(read('mcp-reference.md')).toBe(mcp);
        for (const name of MCP_TOOL_NAMES)
            expect(mcp).toContain(`### ${name}\n`);
    });

    it('接入说明里的配置位置表是最新的', () => {
        const doc = read('agents.md');
        expect(mergeAgentTable(doc)).toBe(doc);
        for (const tool of AGENT_TOOLS) expect(doc).toContain(`\`${tool.id}\``);
    });
});
