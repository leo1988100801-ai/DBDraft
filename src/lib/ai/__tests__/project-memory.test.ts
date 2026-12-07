import { describe, expect, it } from 'vitest';
import { maskSecrets, projectMemoryText } from '../project-memory';
import { runAiTool } from '../ai-tools';
import type { Diagram } from '@/lib/domain/diagram';
import { DatabaseType } from '@/lib/domain/database-type';

describe('maskSecrets', () => {
    it('masks keys, passwords and credentials in URLs', () => {
        const { text, masked } = maskSecrets(
            'key sk-abcdef1234567890 ak LTAI5tAbCdEfGhIjKlMn password=hunter2 jdbc:mysql://root:pa55@db:3306/x'
        );
        expect(masked).toBe(true);
        expect(text).not.toContain('abcdef1234567890');
        expect(text).not.toContain('LTAI5tAbCdEfGhIjKlMn');
        expect(text).not.toContain('hunter2');
        expect(text).not.toContain('pa55');
        expect(text).toContain('password=***');
        expect(text).toContain('root:***@db');
    });

    it('leaves normal conventions alone', () => {
        const input = '金额统一用 decimal(18,2)，业务表前缀为 biz_';
        expect(maskSecrets(input)).toEqual({ text: input, masked: false });
    });
});

describe('projectMemoryText', () => {
    it('combines rules and memories', () => {
        expect(projectMemoryText(undefined)).toBe('');
        expect(
            projectMemoryText({
                enabled: true,
                rules: '表名小写',
                memories: [
                    {
                        id: 'm1',
                        text: '金额用 decimal(18,2)',
                        source: 'ai',
                        createdAt: '2026-01-01T00:00:00Z',
                    },
                ],
            })
        ).toBe('项目规范：\n表名小写\n\n项目记忆：\n- 金额用 decimal(18,2)');
    });
});

describe('remember tool', () => {
    const diagram: Diagram = {
        id: 'd',
        name: 'd',
        databaseType: DatabaseType.MYSQL,
        createdAt: new Date(),
        updatedAt: new Date(),
        tables: [],
        relationships: [],
    };

    it('stores through the context and reports errors', () => {
        const saved: string[] = [];
        const ok = runAiTool(
            'remember',
            { text: '业务表前缀为 biz_' },
            {
                diagram,
                addProposal: () => 0,
                addMemory: (text) => {
                    saved.push(text);
                    return { ok: true, masked: false };
                },
            }
        );
        expect(ok.isError).toBeFalsy();
        expect(saved).toEqual(['业务表前缀为 biz_']);

        const bad = runAiTool(
            'remember',
            { text: '' },
            {
                diagram,
                addProposal: () => 0,
                addMemory: () => ({ ok: false, error: '记忆内容不能为空' }),
            }
        );
        expect(bad).toEqual({ text: '记忆内容不能为空', isError: true });
    });
});
