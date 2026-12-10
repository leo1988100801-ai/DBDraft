import { describe, expect, it } from 'vitest';
import type { PlanNode } from '@/lib/desktop/desktop-bridge';
import {
    flattenPlan,
    formatCount,
    formatMs,
    misestimate,
    planStats,
    selfMs,
} from '../plan-format';

const node = (
    label: string,
    extra: Partial<PlanNode> = {},
    children: PlanNode[] = []
): PlanNode => ({ label, details: [], children, ...extra });

const tree = node('Hash Join', { actualMs: 20, rows: 10, actualRows: 12 }, [
    node('Seq Scan', {
        actualMs: 12,
        fullScan: true,
        rows: 5,
        actualRows: 1366,
    }),
    node('Hash', { actualMs: 3 }, [
        node('Index Scan', { actualMs: 2, rows: 100, actualRows: 90 }),
    ]),
]);

describe('执行计划展开', () => {
    it('按树的顺序展开并记下层级和位置', () => {
        const rows = flattenPlan(tree);
        expect(rows.map((r) => [r.id, r.depth, r.node.label])).toEqual([
            ['0', 0, 'Hash Join'],
            ['0.0', 1, 'Seq Scan'],
            ['0.1', 1, 'Hash'],
            ['0.1.0', 2, 'Index Scan'],
        ]);
        expect(rows.map((r) => r.hasChildren)).toEqual([
            true,
            false,
            true,
            false,
        ]);
    });

    it('收起的步骤不展开子步骤', () => {
        const rows = flattenPlan(tree, new Set(['0.1']));
        expect(rows.map((r) => r.id)).toEqual(['0', '0.0', '0.1']);
    });
});

describe('自身耗时', () => {
    it('减去子步骤的耗时', () => {
        expect(selfMs(tree)).toBe(5);
        expect(selfMs(tree.children[1])).toBe(1);
    });

    it('不会小于 0，没有实际耗时时返回 undefined', () => {
        expect(
            selfMs(node('x', { actualMs: 1 }, [node('y', { actualMs: 3 })]))
        ).toBe(0);
        expect(selfMs(node('x'))).toBeUndefined();
    });
});

describe('估算偏差', () => {
    it('相差 10 倍以上且行数够多才算', () => {
        expect(misestimate(node('a', { rows: 5, actualRows: 1366 }))).toBe(273);
        expect(misestimate(node('b', { rows: 2000, actualRows: 100 }))).toBe(
            20
        );
        expect(
            misestimate(node('c', { rows: 100, actualRows: 90 }))
        ).toBeUndefined();
        expect(
            misestimate(node('d', { rows: 1, actualRows: 50 }))
        ).toBeUndefined();
        expect(misestimate(node('e', { rows: 10 }))).toBeUndefined();
    });

    it('实际 0 行按 1 行算倍数', () => {
        expect(misestimate(node('a', { rows: 500, actualRows: 0 }))).toBe(500);
    });
});

describe('汇总', () => {
    it('统计步骤、全表扫描、估算偏差和最慢一步', () => {
        expect(planStats(tree)).toEqual({
            steps: 4,
            fullScans: 1,
            misestimates: 1,
            slowestId: '0.0',
            totalMs: 20,
        });
    });

    it('给了总耗时就用总耗时，没有耗时就没有最慢一步', () => {
        const plain = node('Seq Scan', { rows: 10 });
        expect(planStats(plain, 7)).toEqual({
            steps: 1,
            fullScans: 0,
            misestimates: 0,
            slowestId: undefined,
            totalMs: 7,
        });
    });
});

describe('数字格式', () => {
    it('耗时按大小保留不同位数', () => {
        expect(formatMs(1234.5)).toBe('1235');
        expect(formatMs(13.126)).toBe('13.13');
        expect(formatMs(0.0456)).toBe('0.046');
    });

    it('行数加千分位', () => {
        expect(formatCount(1349890)).toBe('1,349,890');
        expect(formatCount(2.345)).toBe('2.35');
    });
});
