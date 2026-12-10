import type { PlanNode } from '@/lib/desktop/desktop-bridge';

// 执行计划页用到的计算：展开成行、每一步自身的耗时、估算偏差、汇总。

export interface PlanRow {
    /** 从根开始的位置，如 0.1.0，用来记住哪些步骤收起了 */
    id: string;
    depth: number;
    node: PlanNode;
    hasChildren: boolean;
}

/** 按树的顺序展开，收起的步骤不展开子步骤。 */
export const flattenPlan = (
    root: PlanNode,
    collapsed: ReadonlySet<string> = new Set()
): PlanRow[] => {
    const rows: PlanRow[] = [];
    const walk = (node: PlanNode, id: string, depth: number) => {
        rows.push({ id, depth, node, hasChildren: node.children.length > 0 });
        if (collapsed.has(id)) return;
        node.children.forEach((child, i) =>
            walk(child, `${id}.${i}`, depth + 1)
        );
    };
    walk(root, '0', 0);
    return rows;
};

/** 这一步自己花的时间：含子步骤的耗时减去子步骤的耗时。 */
export const selfMs = (node: PlanNode): number | undefined => {
    if (node.actualMs === undefined) return undefined;
    const children = node.children.reduce(
        (sum, child) => sum + (child.actualMs ?? 0),
        0
    );
    return Math.max(0, node.actualMs - children);
};

const MISESTIMATE_RATIO = 10;
const MISESTIMATE_MIN_ROWS = 100;

/** 估算和实际行数相差的倍数；差得不多或行数太少时返回 undefined。 */
export const misestimate = (node: PlanNode): number | undefined => {
    if (node.rows === undefined || node.actualRows === undefined) {
        return undefined;
    }
    const high = Math.max(node.rows, node.actualRows);
    const low = Math.max(Math.min(node.rows, node.actualRows), 1);
    const ratio = high / low;
    return ratio >= MISESTIMATE_RATIO && high >= MISESTIMATE_MIN_ROWS
        ? Math.round(ratio)
        : undefined;
};

export interface PlanStats {
    steps: number;
    fullScans: number;
    misestimates: number;
    /** 自身耗时最长的一步 */
    slowestId?: string;
    /** 算占比用的总耗时 */
    totalMs?: number;
}

export const planStats = (root: PlanNode, totalMs?: number): PlanStats => {
    const rows = flattenPlan(root);
    let slowest: { id: string; ms: number } | undefined;
    for (const row of rows) {
        const ms = selfMs(row.node);
        if (ms !== undefined && ms > 0 && (!slowest || ms > slowest.ms)) {
            slowest = { id: row.id, ms };
        }
    }
    return {
        steps: rows.length,
        fullScans: rows.filter((r) => r.node.fullScan).length,
        misestimates: rows.filter((r) => misestimate(r.node) !== undefined)
            .length,
        slowestId: slowest?.id,
        totalMs: totalMs ?? root.actualMs,
    };
};

export const formatMs = (ms: number) =>
    ms >= 100 ? ms.toFixed(0) : ms >= 1 ? ms.toFixed(2) : ms.toFixed(3);

export const formatCount = (n: number) =>
    Number.isInteger(n)
        ? n.toLocaleString('zh-CN')
        : n.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
