import React from 'react';
import { CircleAlert, CircleCheck, FolderOpen, Loader2, X } from 'lucide-react';
import { Button } from '@/components/button/button';
import { cn } from '@/lib/utils';
import {
    cancelExport,
    dismissExport,
    revealExport,
    useExportJob,
} from '@/lib/desktop/query/export-store';
import { describeSummary } from '@/lib/desktop/query/export-options';

/** 结果区底部的导出进度；完成后留着结果，直到用户关掉。 */
export const ExportStatus: React.FC<{ tabId: string }> = ({ tabId }) => {
    const job = useExportJob(tabId);
    if (!job) return null;

    const close = (
        <Button
            variant="ghost"
            className="h-6 px-1.5"
            aria-label="关闭"
            title="关闭"
            onClick={() => dismissExport(tabId)}
        >
            <X className="size-3.5" />
        </Button>
    );

    if (job.status === 'running') {
        const percent = job.total
            ? Math.min(100, Math.round((job.rows / job.total) * 100))
            : undefined;
        return (
            <div
                className="flex shrink-0 items-center gap-2 border-t px-2 py-1 text-xs"
                data-testid="export-status"
                data-status="running"
            >
                <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
                <span className="truncate">
                    {job.cancelling ? '正在取消导出到' : '正在导出到'}{' '}
                    {job.file}：已写入 {job.rows.toLocaleString('zh-CN')}
                    {job.total !== undefined
                        ? ` / ${job.total.toLocaleString('zh-CN')}`
                        : ''}{' '}
                    行
                </span>
                {percent !== undefined ? (
                    <div className="h-1.5 w-32 shrink-0 overflow-hidden rounded bg-muted">
                        <div
                            className="h-full bg-primary transition-[width]"
                            style={{ width: `${percent}%` }}
                        />
                    </div>
                ) : null}
                <Button
                    variant="ghost"
                    className="ml-auto h-6 px-2 text-xs"
                    disabled={job.cancelling}
                    onClick={() => cancelExport(tabId)}
                >
                    取消
                </Button>
            </div>
        );
    }

    if (job.status === 'done' && job.summary) {
        const [first, ...notes] = describeSummary(job.summary);
        return (
            <div
                className="flex shrink-0 items-start gap-2 border-t px-2 py-1 text-xs"
                data-testid="export-status"
                data-status="done"
            >
                <CircleCheck
                    className={cn(
                        'mt-0.5 size-3.5 shrink-0',
                        notes.length ? 'text-amber-600' : 'text-emerald-600'
                    )}
                />
                <div className="min-w-0 flex-1">
                    <div className="truncate" title={first}>
                        {first}
                    </div>
                    {notes.map((note) => (
                        <div
                            key={note}
                            className="text-amber-700 dark:text-amber-400"
                        >
                            {note}
                        </div>
                    ))}
                </div>
                <Button
                    variant="ghost"
                    className="h-6 gap-1 px-2 text-xs"
                    onClick={() => revealExport(tabId)}
                >
                    <FolderOpen className="size-3.5" />
                    打开所在文件夹
                </Button>
                {close}
            </div>
        );
    }

    return (
        <div
            className="flex shrink-0 items-center gap-2 border-t px-2 py-1 text-xs"
            data-testid="export-status"
            data-status={job.status}
        >
            {job.status === 'error' ? (
                <>
                    <CircleAlert className="size-3.5 shrink-0 text-red-600" />
                    <span className="min-w-0 flex-1 text-red-600">
                        导出失败：{job.error}
                    </span>
                </>
            ) : (
                <span className="min-w-0 flex-1 text-muted-foreground">
                    导出已取消，没写完的文件已删除。
                </span>
            )}
            {close}
        </div>
    );
};
