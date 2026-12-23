import React from 'react';
import { CircleAlert, CircleCheck, CircleSlash } from 'lucide-react';
import type { QueryRun } from '@/lib/desktop/query/query-run-store';

const SCOPE_LABEL = {
    statement: '当前语句',
    selection: '选中部分',
    all: '全部语句',
} as const;

const preview = (sql: string) => {
    const line = sql.replace(/\s+/g, ' ').trim();
    return line.length > 80 ? `${line.slice(0, 80)}…` : line;
};

/** 每条语句一行：返回的行数、影响的行数或错误。 */
export const QueryResultSummary: React.FC<{ run?: QueryRun }> = ({ run }) => {
    if (!run) {
        return (
            <div className="p-3 text-xs text-muted-foreground">
                按 Ctrl+Enter 执行光标所在的语句，Ctrl+Shift+Enter 执行全部。
            </div>
        );
    }
    if (run.status === 'running') {
        return (
            <div className="p-3 text-xs text-muted-foreground">
                {run.explain === 'analyze'
                    ? '正在实际执行并分析…'
                    : run.explain
                      ? '正在分析执行计划…'
                      : `正在执行${SCOPE_LABEL[run.scope]}…`}
            </div>
        );
    }
    const error = run.error ?? run.plan?.error;
    if (error) {
        return (
            <div className="whitespace-pre-wrap p-3 text-xs text-red-600">
                {run.explain ? (
                    <div className="mb-1 font-mono text-muted-foreground">
                        {preview(run.plan?.statement ?? run.sql)}
                    </div>
                ) : null}
                {error}
            </div>
        );
    }
    const result = run.result;
    if (!result) return null;
    const skipped = result.statementCount - result.results.length;
    return (
        <div className="space-y-1 overflow-auto p-2 text-xs">
            <div className="text-muted-foreground">
                执行了{SCOPE_LABEL[run.scope]}，共 {result.statementCount} 条
                {run.finishedAt
                    ? `，用时 ${((run.finishedAt - run.startedAt) / 1000).toFixed(2)} 秒`
                    : ''}
                {result.reconnected
                    ? '。上次的连接已断开，这次是重新连接的，之前的事务和会话设置已丢失'
                    : ''}
            </div>
            {result.results.map((r) => (
                <div
                    key={r.index}
                    data-statement={r.index}
                    className="flex items-start gap-1.5"
                >
                    {r.error ? (
                        r.cancelled ? (
                            <CircleSlash className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
                        ) : (
                            <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-red-600" />
                        )
                    ) : (
                        <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-emerald-600" />
                    )}
                    <div className="min-w-0">
                        <div className="truncate font-mono text-muted-foreground">
                            {r.index + 1}. {preview(r.statement)}
                        </div>
                        <div className={r.error ? 'text-red-600' : ''}>
                            {r.error
                                ? r.error
                                : r.columns?.length
                                  ? `${r.fetched ?? 0} 行${r.done ? '' : '（还有更多）'}，${r.columns.length} 列`
                                  : `完成${r.affectedRows !== undefined ? `，影响 ${r.affectedRows} 行` : ''}`}
                            {r.extraResults
                                ? `；后面还有 ${r.extraResults} 个结果集没有显示`
                                : ''}
                            <span className="ml-2 text-muted-foreground">
                                {r.ms} 毫秒
                            </span>
                        </div>
                    </div>
                </div>
            ))}
            {skipped > 0 ? (
                <div className="text-muted-foreground">
                    其余 {skipped} 条语句未执行。
                </div>
            ) : null}
        </div>
    );
};
