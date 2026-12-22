import React from 'react';
import { CircleAlert } from 'lucide-react';
import { Checkbox } from '@/components/checkbox/checkbox';
import { Input } from '@/components/input/input';
import { Spinner } from '@/components/spinner/spinner';
import type {
    WriteConfirm,
    WriteEstimates,
    WritePlan,
} from '@/lib/desktop/desktop-bridge';
import { dangerText, rowsText } from '@/lib/desktop/write-outcome';
import { cn } from '@/lib/utils';

const preview = (sql: string) => {
    const flat = sql.replace(/\s+/g, ' ').trim();
    return flat.length > 120 ? `${flat.slice(0, 120)}…` : flat;
};

const estimateText = (e?: WriteEstimates[number]) =>
    !e
        ? undefined
        : e.source === 'plan'
          ? `估算约 ${rowsText(e.rows)} 行（执行计划）`
          : e.source === 'values'
            ? `将插入 ${rowsText(e.rows)} 行`
            : `预计影响 ${rowsText(e.rows)} 行（按现在的数据计数）`;

export interface WritePlanPanelProps {
    plan?: WritePlan;
    estimates?: WriteEstimates;
    estimating?: boolean;
    error?: string;
    /** 生产连接时传入连接名 */
    prod?: { name: string };
    value: WriteConfirm;
    onChange: (value: WriteConfirm) => void;
    disabled?: boolean;
    /** 每条写语句应正好影响 1 行（表数据编辑），代替影响行数估算 */
    expectOne?: boolean;
}

export const WritePlanPanel: React.FC<WritePlanPanelProps> = ({
    plan,
    estimates,
    estimating,
    error,
    prod,
    value,
    onChange,
    disabled,
    expectOne,
}) => {
    if (error) {
        return (
            <div className="flex items-start gap-1.5 text-sm text-destructive">
                <CircleAlert className="mt-0.5 size-4 shrink-0" />
                <span className="whitespace-pre-wrap break-all">{error}</span>
            </div>
        );
    }
    if (!plan) {
        return (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner size="small" />
                正在生成执行方案…
            </div>
        );
    }
    // 连续几条不能回滚的语句合在一起显示，说明只写一次。
    const blocks = plan.groups.reduce<
        { transactional: boolean; indexes: number[]; note?: string }[]
    >((list, group) => {
        const last = list[list.length - 1];
        if (
            last &&
            !last.transactional &&
            !group.transactional &&
            last.note === group.note
        ) {
            last.indexes = [...last.indexes, ...group.indexes];
        } else {
            list.push({ ...group });
        }
        return list;
    }, []);
    const multi = blocks.length > 1;
    return (
        <div className="flex flex-col gap-2 text-sm" data-testid="write-plan">
            {plan.notes.map((note) => (
                <div
                    key={note}
                    className={cn(
                        'rounded-md border px-2 py-1.5 text-xs',
                        plan.rollbackable
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                            : 'border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                    )}
                    data-testid="write-plan-note"
                >
                    {note}
                </div>
            ))}
            <div className="flex max-h-72 flex-col gap-2 overflow-y-auto pr-1">
                {blocks.map((group, g) => (
                    <div
                        key={g}
                        className="flex flex-col gap-1"
                        data-testid="write-plan-group"
                        data-transactional={group.transactional}
                    >
                        <div className="text-xs font-medium text-muted-foreground">
                            {multi ? `第 ${g + 1} 步 · ` : ''}
                            {group.transactional
                                ? '事务：出错时整体回滚'
                                : `不能回滚：${group.note ?? ''}`}
                        </div>
                        {group.indexes.map((index) => {
                            const s = plan.statements[index];
                            const e = estimates?.[index];
                            return (
                                <div
                                    key={index}
                                    className="flex flex-col gap-0.5 rounded border px-2 py-1"
                                    data-testid="write-plan-statement"
                                >
                                    <code className="break-all font-mono text-xs">
                                        {preview(s.statement)}
                                    </code>
                                    <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                                        {s.kind === 'dml' && expectOne ? (
                                            <span data-testid="write-plan-estimate">
                                                应影响 1 行，不是 1 行时全部回滚
                                            </span>
                                        ) : s.kind === 'dml' ? (
                                            estimating && !e ? (
                                                <span>正在估算影响行数…</span>
                                            ) : (
                                                <span data-testid="write-plan-estimate">
                                                    {estimateText(e) ??
                                                        '影响行数估算不了'}
                                                </span>
                                            )
                                        ) : (
                                            <span>
                                                {s.kind === 'ddl'
                                                    ? '结构变更'
                                                    : '查询'}
                                            </span>
                                        )}
                                    </div>
                                    {s.dangers.map((d) => (
                                        <div
                                            key={d}
                                            className="font-medium text-red-600 dark:text-red-400"
                                            data-testid="write-plan-danger"
                                        >
                                            {dangerText(d, e?.rows)}
                                        </div>
                                    ))}
                                </div>
                            );
                        })}
                    </div>
                ))}
            </div>
            {plan.dangers.length ? (
                <label className="flex items-center gap-2 rounded-md border border-red-300 bg-red-50 px-2 py-1.5 text-xs text-red-700 dark:bg-red-950 dark:text-red-300">
                    <Checkbox
                        checked={value.dangers === true}
                        disabled={disabled}
                        onCheckedChange={(v) =>
                            onChange({ ...value, dangers: v === true })
                        }
                        data-testid="write-plan-danger-ack"
                    />
                    我已核对上面标红的语句，确认要执行
                </label>
            ) : null}
            {prod ? (
                <div className="flex flex-col gap-1 rounded-md border border-red-300 p-2 text-xs">
                    <span className="text-red-700 dark:text-red-300">
                        这是生产连接。请输入连接名「{prod.name}」确认：
                    </span>
                    <Input
                        className="h-8"
                        value={value.name ?? ''}
                        disabled={disabled}
                        placeholder={prod.name}
                        onChange={(e) =>
                            onChange({ ...value, name: e.target.value })
                        }
                        data-testid="write-plan-prod-name"
                    />
                </div>
            ) : null}
        </div>
    );
};
