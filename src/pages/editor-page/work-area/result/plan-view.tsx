import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Copy } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/button/button';
import type { ExplainResult } from '@/lib/desktop/desktop-bridge';
import {
    flattenPlan,
    formatCount,
    formatMs,
    misestimate,
    planStats,
    selfMs,
} from '@/lib/desktop/query/plan-format';

export interface PlanViewProps {
    plan: ExplainResult;
    /** 标题栏右侧的额外按钮（如“让 AI 分析”） */
    actions?: React.ReactNode;
}

const Flag: React.FC<{
    flag: string;
    tone: 'red' | 'amber' | 'muted';
    title?: string;
    children: React.ReactNode;
}> = ({ flag, tone, title, children }) => (
    <span
        data-flag={flag}
        title={title}
        className={cn(
            'shrink-0 rounded px-1 text-[10px] leading-4',
            tone === 'red' &&
                'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300',
            tone === 'amber' &&
                'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
            tone === 'muted' && 'bg-muted text-muted-foreground'
        )}
    >
        {children}
    </span>
);

/** 执行计划：树形表格列出每一步，标出最慢、全表扫描和估算偏差大的步骤；可切换看原文。 */
export const PlanView: React.FC<PlanViewProps> = ({ plan, actions }) => {
    const [showRaw, setShowRaw] = useState(false);
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
    const [copied, setCopied] = useState(false);
    const root = plan.root;
    const analyze = plan.analyze;
    const stats = useMemo(
        () => (root ? planStats(root, plan.totalMs) : undefined),
        [root, plan.totalMs]
    );
    const rows = useMemo(
        () => (root ? flattenPlan(root, collapsed) : []),
        [root, collapsed]
    );
    // ClickHouse 等不给成本，没有就不显示这一列。
    const showCost = useMemo(
        () =>
            !analyze &&
            !!root &&
            flattenPlan(root).some((r) => r.node.cost !== undefined),
        [root, analyze]
    );

    const toggle = (id: string) =>
        setCollapsed((current) => {
            const next = new Set(current);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });

    const copyRaw = () => {
        navigator.clipboard
            ?.writeText(plan.raw ?? '')
            .then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
            })
            .catch(() => {});
    };

    const raw = showRaw || !root;
    const summary = [
        stats ? `共 ${stats.steps} 步` : null,
        plan.planningMs !== undefined
            ? `规划 ${formatMs(plan.planningMs)} 毫秒`
            : null,
        plan.totalMs !== undefined
            ? `执行 ${formatMs(plan.totalMs)} 毫秒`
            : null,
        `往返 ${plan.ms} 毫秒`,
    ].filter(Boolean);

    return (
        <div data-testid="plan-view" className="flex h-full min-h-0 flex-col">
            <div className="flex h-7 shrink-0 items-center gap-2 border-b bg-muted/30 px-2 text-xs">
                <span className="font-medium">
                    {analyze ? '实际执行分析' : '执行计划'}
                </span>
                <span className="truncate text-muted-foreground">
                    {summary.join(' · ')}
                </span>
                {stats?.fullScans ? (
                    <Flag flag="full-scan" tone="amber">
                        全表扫描 {stats.fullScans} 处
                    </Flag>
                ) : null}
                {stats?.misestimates ? (
                    <Flag flag="misestimate" tone="amber">
                        估算偏差大 {stats.misestimates} 处
                    </Flag>
                ) : null}
                <div className="ml-auto flex shrink-0 items-center gap-1">
                    {root ? (
                        <Button
                            variant="ghost"
                            className="h-6 px-2 text-xs"
                            aria-pressed={showRaw}
                            onClick={() => setShowRaw((v) => !v)}
                        >
                            {showRaw ? '树形' : '原文'}
                        </Button>
                    ) : null}
                    <Button
                        variant="ghost"
                        className="h-6 gap-1 px-2 text-xs"
                        title="复制数据库返回的原文"
                        disabled={!plan.raw}
                        onClick={copyRaw}
                    >
                        <Copy className="size-3" />
                        {copied ? '已复制' : '复制原文'}
                    </Button>
                    {actions}
                </div>
            </div>
            {plan.parseFailed ? (
                <div className="border-b px-2 py-1 text-xs text-amber-700">
                    无法解析执行计划，下面是数据库返回的原文。
                </div>
            ) : null}
            {raw ? (
                <pre
                    data-testid="plan-raw"
                    className="min-h-0 flex-1 overflow-auto whitespace-pre p-2 font-mono text-xs"
                >
                    {plan.raw}
                </pre>
            ) : (
                <div className="min-h-0 flex-1 overflow-auto text-xs">
                    <table className="w-full border-collapse">
                        <thead className="sticky top-0 z-10 bg-background">
                            <tr className="border-b text-left text-muted-foreground">
                                <th className="px-2 py-1 font-normal">步骤</th>
                                <th className="w-24 px-2 py-1 text-right font-normal">
                                    估算行数
                                </th>
                                {analyze ? (
                                    <>
                                        <th className="w-24 px-2 py-1 text-right font-normal">
                                            实际行数
                                        </th>
                                        <th className="w-24 px-2 py-1 text-right font-normal">
                                            耗时（毫秒）
                                        </th>
                                        <th className="w-32 px-2 py-1 font-normal">
                                            自身耗时占比
                                        </th>
                                    </>
                                ) : showCost ? (
                                    <th className="w-24 px-2 py-1 text-right font-normal">
                                        成本
                                    </th>
                                ) : null}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map(({ id, depth, node, hasChildren }) => {
                                const own = selfMs(node);
                                const share =
                                    own !== undefined && stats?.totalMs
                                        ? Math.min(1, own / stats.totalMs)
                                        : undefined;
                                const off = misestimate(node);
                                const slowest = stats?.slowestId === id;
                                return (
                                    <tr
                                        key={id}
                                        data-plan-node={id}
                                        data-depth={depth}
                                        className={cn(
                                            'border-b align-top hover:bg-accent/40',
                                            slowest &&
                                                'bg-red-50 dark:bg-red-950/30',
                                            node.neverExecuted &&
                                                'text-muted-foreground'
                                        )}
                                    >
                                        <td className="px-2 py-1">
                                            <div
                                                className="flex items-start gap-1"
                                                style={{
                                                    paddingLeft: depth * 14,
                                                }}
                                            >
                                                {hasChildren ? (
                                                    <button
                                                        type="button"
                                                        className="mt-0.5 shrink-0 text-muted-foreground hover:text-foreground"
                                                        aria-label={
                                                            collapsed.has(id)
                                                                ? '展开'
                                                                : '收起'
                                                        }
                                                        onClick={() =>
                                                            toggle(id)
                                                        }
                                                    >
                                                        {collapsed.has(id) ? (
                                                            <ChevronRight className="size-3.5" />
                                                        ) : (
                                                            <ChevronDown className="size-3.5" />
                                                        )}
                                                    </button>
                                                ) : (
                                                    <span className="w-3.5 shrink-0" />
                                                )}
                                                <div className="min-w-0">
                                                    <div className="flex flex-wrap items-center gap-1">
                                                        <span className="font-medium">
                                                            {node.label}
                                                        </span>
                                                        {node.object ? (
                                                            <span className="font-mono text-muted-foreground">
                                                                {node.object}
                                                            </span>
                                                        ) : null}
                                                        {slowest ? (
                                                            <Flag
                                                                flag="slowest"
                                                                tone="red"
                                                            >
                                                                最慢
                                                            </Flag>
                                                        ) : null}
                                                        {node.fullScan ? (
                                                            <Flag
                                                                flag="full-scan"
                                                                tone="amber"
                                                            >
                                                                全表扫描
                                                            </Flag>
                                                        ) : null}
                                                        {off ? (
                                                            <Flag
                                                                flag="misestimate"
                                                                tone="amber"
                                                                title="估算行数和实际行数相差很大，统计信息可能过期"
                                                            >
                                                                估算偏差 {off}{' '}
                                                                倍
                                                            </Flag>
                                                        ) : null}
                                                        {node.neverExecuted ? (
                                                            <Flag
                                                                flag="never"
                                                                tone="muted"
                                                            >
                                                                未执行
                                                            </Flag>
                                                        ) : null}
                                                        {node.loops &&
                                                        node.loops > 1 ? (
                                                            <span className="text-muted-foreground">
                                                                ×{' '}
                                                                {formatCount(
                                                                    node.loops
                                                                )}{' '}
                                                                次
                                                            </span>
                                                        ) : null}
                                                    </div>
                                                    {node.details.map(
                                                        (line, i) => (
                                                            <div
                                                                key={i}
                                                                className="whitespace-pre-wrap break-all text-[11px] text-muted-foreground"
                                                            >
                                                                {line}
                                                            </div>
                                                        )
                                                    )}
                                                </div>
                                            </div>
                                        </td>
                                        <td className="px-2 py-1 text-right tabular-nums">
                                            {node.rows !== undefined
                                                ? formatCount(node.rows)
                                                : ''}
                                        </td>
                                        {analyze ? (
                                            <>
                                                <td className="px-2 py-1 text-right tabular-nums">
                                                    {node.actualRows !==
                                                    undefined
                                                        ? formatCount(
                                                              node.actualRows
                                                          )
                                                        : ''}
                                                </td>
                                                <td className="px-2 py-1 text-right tabular-nums">
                                                    {node.actualMs !== undefined
                                                        ? formatMs(
                                                              node.actualMs
                                                          )
                                                        : ''}
                                                </td>
                                                <td className="px-2 py-1">
                                                    {share !== undefined ? (
                                                        <div className="flex items-center gap-1">
                                                            <div className="h-1.5 flex-1 rounded bg-muted">
                                                                <div
                                                                    className={cn(
                                                                        'h-1.5 rounded',
                                                                        slowest
                                                                            ? 'bg-red-500'
                                                                            : 'bg-sky-500'
                                                                    )}
                                                                    style={{
                                                                        width: `${share * 100}%`,
                                                                    }}
                                                                />
                                                            </div>
                                                            <span className="w-9 text-right tabular-nums text-muted-foreground">
                                                                {Math.round(
                                                                    share * 100
                                                                )}
                                                                %
                                                            </span>
                                                        </div>
                                                    ) : null}
                                                </td>
                                            </>
                                        ) : showCost ? (
                                            <td className="px-2 py-1 text-right tabular-nums">
                                                {node.cost !== undefined
                                                    ? formatCount(node.cost)
                                                    : ''}
                                            </td>
                                        ) : null}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
};
