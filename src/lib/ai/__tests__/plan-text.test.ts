import { describe, expect, it } from 'vitest';
import type { PlanNode } from '@/lib/desktop/desktop-bridge';
import { countFullScans, planToText } from '../plan-text';

const leaf = (label: string, extra: Partial<PlanNode> = {}): PlanNode => ({
    label,
    details: [],
    children: [],
    ...extra,
});

describe('执行计划转文字', () => {
    it('按层缩进，标出全表扫描、实际行数和未执行的步骤', () => {
        const root = leaf('Nested Loop', {
            rows: 1500000,
            cost: 12.345,
            children: [
                leaf('Seq Scan', { object: 'orders', fullScan: true }),
                leaf('Index Scan', {
                    object: 'users_pkey',
                    actualRows: 3,
                    actualMs: 0.5,
                    loops: 4,
                    neverExecuted: true,
                    details: ['Index Cond: (id = o.user_id)'],
                }),
            ],
        });
        const text = planToText({
            statement: 'select 1',
            analyze: false,
            ms: 3,
            root,
            planningMs: 0.2,
        });
        expect(text.split('\n')).toEqual([
            '语句：select 1',
            '规划耗时 0.2 ms',
            '全表扫描 1 处',
            '- Nested Loop (估算 1.5M 行，成本 12.35)',
            '  - Seq Scan on orders [全表扫描]',
            '  - Index Scan on users_pkey (实际 3 行，0.5 ms，4 次) [未执行]',
            '      Index Cond: (id = o.user_id)',
        ]);
        expect(countFullScans(root)).toBe(1);
        expect(countFullScans(undefined)).toBe(0);
    });

    it('解析失败时给原文，出错时给错误，太长时截断', () => {
        expect(
            planToText({
                statement: 'select 1',
                analyze: false,
                ms: 1,
                raw: 'Expression\n  ReadFromStorage',
                parseFailed: true,
            })
        ).toContain('数据库返回的计划原文：\nExpression');
        expect(
            planToText({
                statement: 'x',
                analyze: false,
                ms: 1,
                error: '语法错误',
            })
        ).toBe('执行计划出错：语法错误');
        const wide = leaf('Append', {
            children: Array.from({ length: 500 }, (_, i) =>
                leaf('Seq Scan', { object: `part_${i}` })
            ),
        });
        const text = planToText(
            { statement: 'select 1', analyze: false, ms: 1, root: wide },
            1000
        );
        expect(text.length).toBeLessThan(1100);
        expect(text).toContain('计划太长，已截断');
    });
});
