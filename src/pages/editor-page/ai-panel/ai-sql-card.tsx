import React, { useState } from 'react';
import {
    ChevronDown,
    ChevronRight,
    CircleAlert,
    Database,
    PenLine,
    SquarePlus,
} from 'lucide-react';
import { Button } from '@/components/button/button';
import { Spinner } from '@/components/spinner/spinner';
import { useToast } from '@/components/toast/use-toast';
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/alert-dialog/alert-dialog';
import { cn } from '@/lib/utils';
import { useChartDB } from '@/hooks/use-chartdb';
import type { SqlCardItem, SqlCardStatus } from '@/lib/ai/ai-chat-store';
import {
    cancelSqlCard,
    discardSqlWrite,
    executeSqlQuery,
    executeSqlWrite,
    planSqlWrite,
    rejectSqlQuery,
} from '@/lib/ai/sql-cards';
import type {
    AiQueryResult,
    WriteConfirm,
    WriteEstimates,
    WritePlan,
} from '@/lib/desktop/desktop-bridge';
import { WritePlanPanel } from '@/dialogs/write-confirm/write-plan-panel';
import { writeConfirmReady } from '@/lib/desktop/write-outcome';
import {
    connectionEnvLabel,
    connectionEnvStyle,
    type ConnectionEnv,
} from '@/lib/desktop/connection-env';
import {
    profileToConnection,
    useConnectionProfiles,
} from '@/lib/desktop/connection-profiles';
import { openTab } from '@/lib/desktop/query/query-tabs-store';
import { cellPreview } from '@/lib/desktop/query/result-format';
import { ExportMenu } from '../work-area/result/export-menu';
import { ExportStatus } from '../work-area/result/export-status';

const STATUS_LABEL: Record<
    SqlCardItem['mode'],
    Record<SqlCardStatus, string>
> = {
    read: {
        confirm: '等待你确认',
        running: '执行中',
        done: '已执行',
        failed: '执行出错',
        rejected: '已拒绝',
        cancelled: '已取消',
    },
    write: {
        confirm: '等待你确认',
        running: '执行中',
        done: '已执行',
        failed: '执行出错',
        rejected: '已放弃',
        cancelled: '没有执行',
    },
};

const ResultTable: React.FC<{ result: AiQueryResult }> = ({ result }) => {
    const columns = result.columns ?? [];
    const rows = result.rows ?? [];
    if (!columns.length) return null;
    return (
        <div className="max-h-64 overflow-auto rounded border">
            <table className="w-max min-w-full border-collapse font-mono text-[11px]">
                <thead className="sticky top-0 bg-muted">
                    <tr>
                        {columns.map((c, i) => (
                            <th
                                key={i}
                                className="border-b px-1.5 py-0.5 text-left font-medium"
                            >
                                {c.name}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row, r) => (
                        <tr key={r} className="even:bg-muted/40">
                            {columns.map((_, i) => (
                                <td
                                    key={i}
                                    className="max-w-64 truncate px-1.5 py-0.5"
                                >
                                    {row[i] === null || row[i] === undefined ? (
                                        <span className="italic text-muted-foreground">
                                            NULL
                                        </span>
                                    ) : (
                                        cellPreview(row[i])
                                    )}
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
};

const rowSummary = (result: AiQueryResult) => {
    const fetched = result.fetched ?? 0;
    const shown = result.rows?.length;
    const total = result.more
        ? `至少 ${fetched.toLocaleString('zh-CN')} 行`
        : `共 ${fetched.toLocaleString('zh-CN')} 行`;
    return `${total}${shown !== undefined && shown < fetched ? `，这里显示前 ${shown} 行` : ''}${
        result.ms !== undefined ? ` · ${result.ms} 毫秒` : ''
    }`;
};

export const AiSqlCard: React.FC<{
    sessionKey: string;
    item: SqlCardItem;
}> = ({ sessionKey, item }) => {
    const { toast } = useToast();
    const { currentDiagram } = useChartDB();
    const databaseType = currentDiagram.databaseType;
    const profiles = useConnectionProfiles(databaseType);
    const profile = profiles.find((p) => p.id === item.connectionId);
    const [showSent, setShowSent] = useState(false);
    const [confirmWrite, setConfirmWrite] = useState(false);
    const [planState, setPlanState] = useState<{
        plan?: WritePlan;
        estimates?: WriteEstimates;
        error?: string;
    }>();
    const [confirmValue, setConfirmValue] = useState<WriteConfirm>({});
    const openWriteConfirm = () => {
        setPlanState(undefined);
        setConfirmValue({});
        setConfirmWrite(true);
        void planSqlWrite(databaseType, item).then(setPlanState);
    };
    const write = item.mode === 'write';
    const env = (
        item.env in connectionEnvStyle ? item.env : 'dev'
    ) as ConnectionEnv;
    const waiting = item.status === 'confirm';
    const result = item.result;

    const openInTab = () => {
        const id = openTab({
            connectionId: profile?.id,
            sql: `${item.sql}\n`,
        });
        if (!id) {
            toast({
                title: '无法新开查询标签',
                description: '标签已经很多了，请先关闭一些',
                variant: 'destructive',
            });
        }
    };

    return (
        <div
            className={cn(
                'flex flex-col gap-1.5 rounded-md border px-2.5 py-2 text-xs',
                waiting &&
                    (write
                        ? 'border-amber-500/70 bg-amber-500/5'
                        : 'border-primary/60 bg-primary/5')
            )}
            data-testid="ai-sql-card"
            data-mode={item.mode}
            data-status={item.status}
        >
            <div className="flex items-center gap-1.5">
                {write ? (
                    <PenLine className="size-3.5 shrink-0 text-amber-600" />
                ) : (
                    <Database className="size-3.5 shrink-0 text-primary" />
                )}
                <span className="min-w-0 truncate font-medium">
                    {write ? '写入' : '查询'}：{item.summary}
                </span>
                <span
                    className={cn(
                        'ml-auto shrink-0 text-muted-foreground',
                        item.status === 'failed' && 'text-destructive'
                    )}
                >
                    {item.status === 'cancelled' && item.writeResults
                        ? '已取消'
                        : STATUS_LABEL[item.mode][item.status]}
                </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                <span
                    className={cn(
                        'rounded px-1.5 py-px text-[10px]',
                        connectionEnvStyle[env].badge
                    )}
                >
                    {connectionEnvLabel[env]}
                </span>
                <span>连接：{item.connectionName}</span>
                {item.database ? <span>库：{item.database}</span> : null}
                <span
                    className={cn(
                        'rounded border px-1 py-px text-[10px]',
                        write
                            ? 'border-amber-500 text-amber-700'
                            : 'border-emerald-500 text-emerald-700'
                    )}
                >
                    {write ? '写入' : '只读'}
                </span>
                {item.auto ? <span>已按连接设置自动执行</span> : null}
            </div>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-muted px-2 py-1.5 font-mono text-[11px]">
                {item.sql}
            </pre>

            {waiting && write ? (
                <div className="text-amber-700">
                    执行后会修改数据库。点“执行写入…”先看执行方案：哪些语句放在事务里、出错时能否回滚、大约影响多少行。
                </div>
            ) : null}

            {item.status === 'running' ? (
                <div className="flex items-center gap-2 text-muted-foreground">
                    <Spinner size="small" />
                    执行中…
                    <Button
                        size="sm"
                        variant="outline"
                        className="h-6 text-xs"
                        onClick={() => void cancelSqlCard(item.id)}
                    >
                        取消
                    </Button>
                </div>
            ) : null}

            {result && !result.error ? (
                <>
                    {item.rowsDropped ? (
                        <div className="text-muted-foreground">
                            结果没有保存在对话记录里，需要时在查询标签中重新执行。
                        </div>
                    ) : (
                        <ResultTable result={result} />
                    )}
                    <div className="text-muted-foreground">
                        {rowSummary(result)}
                    </div>
                </>
            ) : null}

            {item.writeResults?.length ? (
                <div className="flex flex-col gap-1">
                    {item.writeResults.map((r, i) => (
                        <div key={i} className="flex flex-col gap-1">
                            <div
                                className={cn(
                                    'text-muted-foreground',
                                    r.error && 'text-destructive'
                                )}
                                data-testid="ai-sql-write-result"
                                data-status={r.status ?? 'ok'}
                            >
                                第 {i + 1} 条：
                                {r.error
                                    ? r.error
                                    : r.status === 'skipped'
                                      ? '没有执行'
                                      : `${
                                            r.columns?.length
                                                ? rowSummary(r)
                                                : r.affectedRows !== undefined
                                                  ? `影响 ${r.affectedRows} 行`
                                                  : '已执行'
                                        }${r.status === 'rolledBack' ? '，已回滚' : ''}`}
                            </div>
                            {!r.error &&
                            !item.rowsDropped &&
                            r.columns?.length ? (
                                <ResultTable result={r} />
                            ) : null}
                        </div>
                    ))}
                </div>
            ) : null}

            {item.writeSummary ? (
                <div
                    className="text-emerald-700 dark:text-emerald-400"
                    data-testid="ai-sql-write-summary"
                >
                    {item.writeSummary}
                </div>
            ) : null}

            {item.error || result?.error ? (
                <div className="flex items-start gap-1.5 text-destructive">
                    <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                    <span className="whitespace-pre-wrap break-all">
                        {result?.error ?? item.error}
                    </span>
                </div>
            ) : null}

            {item.modelText ? (
                <div className="flex flex-col gap-1">
                    <div className="flex items-center gap-2">
                        <span
                            className={cn(
                                'rounded px-1.5 py-px text-[10px]',
                                item.sentData
                                    ? 'bg-amber-500/15 text-amber-700'
                                    : 'bg-muted text-muted-foreground'
                            )}
                            data-testid="ai-sql-sent-flag"
                        >
                            {item.sentData ? '带了数据' : '未带数据'}
                        </span>
                        <button
                            type="button"
                            className="flex items-center gap-1 text-muted-foreground hover:text-foreground"
                            onClick={() => setShowSent(!showSent)}
                            data-testid="ai-sql-sent-toggle"
                        >
                            {showSent ? (
                                <ChevronDown className="size-3" />
                            ) : (
                                <ChevronRight className="size-3" />
                            )}
                            查看发给 AI 的内容
                        </button>
                    </div>
                    {showSent ? (
                        <pre
                            className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded border px-2 py-1.5 font-mono text-[11px]"
                            data-testid="ai-sql-sent"
                        >
                            {prettyJson(item.modelText)}
                        </pre>
                    ) : null}
                </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
                {waiting && !write ? (
                    <>
                        <Button
                            size="sm"
                            className="h-7 text-xs"
                            data-testid="ai-sql-run"
                            onClick={() =>
                                void executeSqlQuery(
                                    sessionKey,
                                    databaseType,
                                    item.id
                                )
                            }
                        >
                            执行
                        </Button>
                        <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            data-testid="ai-sql-reject"
                            onClick={() => rejectSqlQuery(sessionKey, item.id)}
                        >
                            拒绝
                        </Button>
                    </>
                ) : null}
                {waiting && write ? (
                    <>
                        <Button
                            size="sm"
                            variant="destructive"
                            className="h-7 text-xs"
                            data-testid="ai-sql-write"
                            disabled={!profile}
                            onClick={openWriteConfirm}
                        >
                            执行写入…
                        </Button>
                        <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            onClick={() => discardSqlWrite(sessionKey, item.id)}
                        >
                            放弃
                        </Button>
                    </>
                ) : null}
                {profile ? (
                    <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 gap-1 px-2 text-xs"
                        title="在新的查询标签中打开这条语句，不执行"
                        data-testid="ai-sql-open-tab"
                        onClick={openInTab}
                    >
                        <SquarePlus className="size-3.5" />
                        在查询标签中打开
                    </Button>
                ) : (
                    <span className="text-muted-foreground">
                        连接「{item.connectionName}」已不在项目里
                    </span>
                )}
                {profile && !write && result?.columns?.length && result.rows ? (
                    <ExportMenu
                        tabId={`ai-${item.id}`}
                        context={{
                            databaseType,
                            connection: profileToConnection(
                                databaseType,
                                profile
                            ),
                            profile,
                            name: item.summary,
                        }}
                        columns={result.columns}
                        statement={item.sql}
                        getRows={() => result.rows ?? []}
                        rowCount={result.rows?.length ?? 0}
                        partial={
                            (result.rows?.length ?? 0) <
                                (result.fetched ?? 0) || !!result.more
                        }
                    />
                ) : null}
            </div>
            <ExportStatus tabId={`ai-${item.id}`} />

            <AlertDialog open={confirmWrite} onOpenChange={setConfirmWrite}>
                <AlertDialogContent className="max-w-2xl">
                    <AlertDialogHeader>
                        <AlertDialogTitle>确认执行写入？</AlertDialogTitle>
                        <AlertDialogDescription asChild>
                            <div className="flex flex-col gap-2 text-sm">
                                <div>
                                    将在
                                    <span
                                        className={cn(
                                            'mx-1 rounded px-1.5 py-px text-xs',
                                            connectionEnvStyle[env].badge
                                        )}
                                    >
                                        {connectionEnvLabel[env]}
                                    </span>
                                    连接「{item.connectionName}」
                                    {item.database
                                        ? `（库 ${item.database}）`
                                        : ''}
                                    上按下面的方案执行。
                                </div>
                                <div className="text-foreground">
                                    <WritePlanPanel
                                        plan={planState?.plan}
                                        estimates={planState?.estimates}
                                        error={planState?.error}
                                        value={confirmValue}
                                        onChange={setConfirmValue}
                                    />
                                </div>
                            </div>
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                            data-testid="ai-sql-write-confirm"
                            disabled={
                                !writeConfirmReady(
                                    planState?.plan,
                                    confirmValue,
                                    undefined
                                )
                            }
                            onClick={() =>
                                void executeSqlWrite(
                                    sessionKey,
                                    databaseType,
                                    item.id,
                                    confirmValue
                                )
                            }
                        >
                            确认执行
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
};

const prettyJson = (text: string) => {
    try {
        return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
        return text;
    }
};
