import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderSkill } from '../help';

const root = path.resolve(__dirname, '../../..');
const read = (...parts: string[]) =>
    readFileSync(path.join(root, ...parts), 'utf8').replace(/\r\n/g, '\n');
const readJson = (...parts: string[]) => JSON.parse(read(...parts));
const { version } = readJson('package.json');

describe('仓库里的 Cursor 插件包', () => {
    it('Skill 和版本号与当前代码一致（不一致时执行 npm run build:electron 或 build:plugin）', () => {
        expect(read('plugins/dbdraft/skills/dbdraft/SKILL.md')).toBe(
            renderSkill(version, 'plugin')
        );
        expect(
            readJson('plugins/dbdraft/.cursor-plugin/plugin.json').version
        ).toBe(version);
    });

    it('清单、MCP 配置和插件目录对得上', () => {
        const manifest = readJson('plugins/dbdraft/.cursor-plugin/plugin.json');
        expect(manifest.name).toBe('dbdraft');
        const market = readJson('.cursor-plugin/marketplace.json');
        expect(market.owner.name).toBeTruthy();
        expect(market.plugins).toEqual([
            expect.objectContaining({
                name: manifest.name,
                source: 'plugins/dbdraft',
            }),
        ]);
        expect(readJson('plugins/dbdraft/mcp.json')).toEqual({
            mcpServers: { dbdraft: { command: 'dbdraft', args: ['mcp'] } },
        });
    });
});
