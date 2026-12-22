import React, { useEffect, useState } from 'react';
import { CircleAlert, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
    fetchMoreRows,
    type QueryRun,
} from '@/lib/desktop/query/query-run-store';
import { QueryResultSummary } from '../query-tab/query-result-summary';
import type { QueryCell } from '@/lib/desktop/desktop-bridge';
import { ResultGrid, type GridEditing, type ServerSort } from './result-grid';
import { PlanView } from './plan-view';
import { ExportMenu, type ExportContext } from './export-menu';
import { ExportStatus } from './export-status';

const MESSAGES = -1;

export interface ResultPanelProps {
    tabId: string;
    run?: QueryRun;
    /** 没执行过时的提示。 */
    placeholder?: React.ReactNode;
    serverSort?: ServerSort;
    /** 执行计划页标题栏右侧的额外按钮 */
    planActions?: React.ReactNode;
    /** 有它时结果网格上显示“导出” */
    exportContext?: ExportContext;
    /** 表数据标签编辑时：最后一个结果显示的行（含修改和新增）和编辑操作 */
    edit?: { rows: QueryCell[][]; grid: GridEditing };
}

/** 执行结果，底部是这个标签的导出进度。 */
export const ResultPanel: React.FC<ResultPanelProps> = (props) => (
    <div className="flex h-full min-h-0 flex-col">
        <div className="min-h-0 flex-1">
            <ResultBody {...props} />
        </div>
        <ExportStatus tabId={props.tabId} />
    </div>
);

/** 每条返回行的语句一页，另有一页“消息”列出每条语句的情况。 */
const ResultBody: React.FC<ResultPanelProps> = ({
    tabId,
    run,
    placeholder,
    serverSort,
    planActions,
    exportContext,
    edit,
}) => {
    const results = run?.result?.results ?? [];
    const pages = results.filter((r) => r.columns?.length);
    const failed = results.some((r) => r.error);
    const lastIndex = results.length - 1;
    const queryId = run?.result?.queryId;

    const [page, setPage] = useState<number>(MESSAGES);
    useEffect(() => {
        // 新结果：有出错时先看消息，否则看最后一个结果。
        setPage(
            failed || !pages.length ? MESSAGES : pages[pages.length - 1].index
        );
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [queryId]);

    if (run?.status === 'done' && run.plan && !run.plan.error) {
        return <PlanView plan={run.plan} actions={planActions} />;
    }

    if (!run || run.status === 'running' || run.error || !run.result) {
        return run ? (
            <QueryResultSummary run={run} />
        ) : (
            <>{placeholder ?? <QueryResultSummary />}</>
        );
    }

    const current = results.find((r) => r.index === page);

    return (
        <div className="flex h-full min-h-0 flex-col">
            <div
                role="tablist"
                aria-label="执行结果"
                className="flex h-7 shrink-0 items-stretch overflow-x-auto border-b bg-muted/30 text-xs [scrollbar-width:thin]"
            >
                {pages.map((r) => (
                    <button
                        key={r.index}
                        type="button"
                        role="tab"
                        aria-selected={page === r.index}
                        title={r.statement}
                        className={cn(
                            'flex shrink-0 items-center gap-1 border-r px-3',
                            page === r.index
                                ? 'bg-background font-medium'
                                : 'text-muted-foreground hover:bg-accent/60'
                        )}
                        onClick={() => setPage(r.index)}
                    >
                        结果 {r.index + 1}
                        {r.index === lastIndex && run.fetching ? (
                            <Loader2 className="size-3 animate-spin" />
                        ) : null}
                    </button>
                ))}
                <button
                    type="button"
                    role="tab"
                    aria-selected={page === MESSAGES}
                    className={cn(
                        'flex shrink-0 items-center gap-1 border-r px-3',
                        page === MESSAGES
                            ? 'bg-background font-medium'
                            : 'text-muted-foreground hover:bg-accent/60'
                    )}
                    onClick={() => setPage(MESSAGES)}
                >
                    {failed ? (
                        <CircleAlert className="size-3 text-red-600" />
                    ) : null}
                    消息
                </button>
            </div>
            <div className="min-h-0 flex-1">
                {current?.columns ? (
                    <ResultGrid
                        key={`${queryId}:${current.index}`}
                        columns={current.columns}
                        rows={
                            edit && current.index === lastIndex
                                ? edit.rows
                                : (current.rows ?? [])
                        }
                        edit={
                            current.index === lastIndex ? edit?.grid : undefined
                        }
                        done={current.done ?? true}
                        limited={current.limited}
                        truncated={current.truncated}
                        loadingMore={
                            current.index === lastIndex && run.fetching
                        }
                        loadError={
                            current.index === lastIndex
                                ? run.fetchError
                                : undefined
                        }
                        onLoadMore={
                            current.index === lastIndex
                                ? () => fetchMoreRows(tabId)
                                : undefined
                        }
                        serverSort={serverSort}
                        toolbarExtra={
                            exportContext
                                ? ({ getRows, count, filtered }) => (
                                      <ExportMenu
                                          tabId={tabId}
                                          context={exportContext}
                                          columns={current.columns ?? []}
                                          statement={current.statement}
                                          getRows={getRows}
                                          rowCount={count}
                                          partial={
                                              filtered ||
                                              !(current.done ?? true) ||
                                              !!current.limited ||
                                              !!current.truncated
                                          }
                                      />
                                  )
                                : undefined
                        }
                    />
                ) : (
                    <div className="h-full overflow-auto">
                        <QueryResultSummary run={run} />
                    </div>
                )}
            </div>
        </div>
    );
};
