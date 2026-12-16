import { describe, expect, it, vi } from 'vitest';
import { exportSQL, parseAiSql, splitSqlForAi } from '../export-sql-script';
import { DatabaseType } from '@/lib/domain/database-type';
import type { Diagram } from '@/lib/domain/diagram';
import type { DBTable } from '@/lib/domain/db-table';

const table = (n: number): DBTable =>
    ({
        id: `t${n}`,
        name: `table_${n}`,
        schema: 'public',
        x: 0,
        y: 0,
        color: '#ccc',
        isView: false,
        createdAt: 0,
        indexes: [],
        fields: [
            {
                id: `t${n}f1`,
                name: 'id',
                type: { id: 'bigint', name: 'bigint' },
                primaryKey: true,
                unique: true,
                nullable: false,
                createdAt: 0,
            },
        ],
    }) as DBTable;

const diagram = (count: number): Diagram => ({
    id: 'd',
    name: 'd',
    databaseType: DatabaseType.POSTGRESQL,
    tables: Array.from({ length: count }, (_, i) => table(i)),
    relationships: [],
    createdAt: new Date(0),
    updatedAt: new Date(0),
});

describe('AI 方言转换导出', () => {
    it('按语句切分，不拆开一条语句', () => {
        const script = [
            'CREATE TABLE a (id int);',
            'CREATE TABLE b (\n  id int\n);',
            'CREATE INDEX i ON b (id);',
        ].join('\n');
        const chunks = splitSqlForAi(script, 40);
        expect(chunks.length).toBeGreaterThan(1);
        expect(chunks.join('\n')).toBe(script);
        chunks.forEach((c) => expect(c.trim().endsWith(';')).toBe(true));
    });

    it('解析 JSON 回答，模型没按 JSON 回答时去掉代码块标记', () => {
        expect(parseAiSql('{"sql":"CREATE TABLE a (id INTEGER);"}')).toBe(
            'CREATE TABLE a (id INTEGER);'
        );
        expect(parseAiSql('```sql\nCREATE TABLE a (id INTEGER);\n```')).toBe(
            'CREATE TABLE a (id INTEGER);'
        );
    });

    it('没有可用模型时给出原因，不发请求', async () => {
        await expect(
            exportSQL(diagram(1), DatabaseType.SQLITE, {
                unavailableReason: '本项目未开启 AI 助手',
            })
        ).rejects.toThrow('本项目未开启 AI 助手');
    });

    it('用配置的模型分批转换并拼接结果', async () => {
        const completeJson = vi.fn(async ({ user }: { user: string }) => ({
            ok: true as const,
            text: JSON.stringify({
                sql: `-- ${(user.match(/CREATE TABLE/g) ?? []).length} tables`,
            }),
        }));
        const streamed: string[] = [];
        const result = await exportSQL(diagram(120), DatabaseType.ORACLE, {
            ai: { bridge: { completeJson }, modelId: 'm1' },
            onResultStream: (text) => streamed.push(text),
        });
        expect(completeJson.mock.calls.length).toBeGreaterThan(1);
        expect(completeJson.mock.calls[0][0]).toMatchObject({ modelId: 'm1' });
        expect(streamed.join('')).toBe(result);
        const total = [...result.matchAll(/-- (\d+) tables/g)].reduce(
            (sum, m) => sum + Number(m[1]),
            0
        );
        expect(total).toBe(120);
    });

    it('模型报错时把原因抛出', async () => {
        const completeJson = vi.fn(async () => ({
            ok: false as const,
            error: '模型没有可用的 API Key',
        }));
        await expect(
            exportSQL(diagram(2), DatabaseType.ORACLE, {
                ai: { bridge: { completeJson } },
            })
        ).rejects.toThrow('模型没有可用的 API Key');
    });
});
