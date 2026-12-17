import type { ExplainResult, PlanNode } from '@/lib/desktop/desktop-bridge';

const MAX_PLAN_CHARS = 6000;
const MAX_DETAIL_CHARS = 160;

const fmt = (n: number) =>
    n >= 1e6
        ? `${(n / 1e6).toFixed(1)}M`
        : n >= 1e4
          ? `${Math.round(n / 1e3)}K`
          : String(Math.round(n * 100) / 100);

const clip = (text: string, max: number) =>
    text.length > max ? `${text.slice(0, max - 1)}…` : text;

const nodeLine = (node: PlanNode) => {
    const parts = [node.label];
    if (node.object) parts.push(`on ${node.object}`);
    const nums = [
        node.rows !== undefined ? `估算 ${fmt(node.rows)} 行` : '',
        node.cost !== undefined ? `成本 ${fmt(node.cost)}` : '',
        node.actualRows !== undefined ? `实际 ${fmt(node.actualRows)} 行` : '',
        node.actualMs !== undefined ? `${fmt(node.actualMs)} ms` : '',
        node.loops && node.loops > 1 ? `${node.loops} 次` : '',
    ].filter(Boolean);
    if (nums.length) parts.push(`(${nums.join('，')})`);
    if (node.fullScan) parts.push('[全表扫描]');
    if (node.neverExecuted) parts.push('[未执行]');
    return parts.join(' ');
};

export const countFullScans = (node?: PlanNode): number =>
    node
        ? (node.fullScan ? 1 : 0) +
          node.children.reduce((sum, c) => sum + countFullScans(c), 0)
        : 0;

/** 把执行计划整理成给模型看的缩进文字，超出上限时截断并说明。 */
export const planToText = (
    result: ExplainResult,
    maxChars = MAX_PLAN_CHARS
): string => {
    if (result.error) return `执行计划出错：${result.error}`;
    const lines: string[] = [];
    const walk = (node: PlanNode, depth: number) => {
        const pad = '  '.repeat(depth);
        lines.push(`${pad}- ${nodeLine(node)}`);
        for (const d of node.details) {
            lines.push(`${pad}    ${clip(d, MAX_DETAIL_CHARS)}`);
        }
        node.children.forEach((c) => walk(c, depth + 1));
    };
    let body: string;
    if (result.root && !result.parseFailed) {
        walk(result.root, 0);
        body = lines.join('\n');
    } else {
        body = result.raw ?? '';
    }
    const head = [
        `语句：${clip(result.statement, 500)}`,
        result.planningMs !== undefined
            ? `规划耗时 ${result.planningMs} ms`
            : '',
        result.root && !result.parseFailed
            ? `全表扫描 ${countFullScans(result.root)} 处`
            : '数据库返回的计划原文：',
    ].filter(Boolean);
    const text = `${head.join('\n')}\n${body}`;
    return text.length > maxChars
        ? `${text.slice(0, maxChars)}\n……（计划太长，已截断）`
        : text;
};
