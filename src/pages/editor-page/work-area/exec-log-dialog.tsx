import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/dialog/dialog';
import { Button } from '@/components/button/button';
import { Input } from '@/components/input/input';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/select/select';
import { cn } from '@/lib/utils';
import {
    desktopBridge,
    type ExecLogEntry,
    type ExecLogPage,
    type ExecLogSource,
} from '@/lib/desktop/desktop-bridge';
import {
    connectionEnvLabel,
    isConnectionEnv,
} from '@/lib/desktop/connection-env';

const PAGE = 200;
const ALL = 'all';
const CURRENT = 'current';

const SOURCE_LABEL: Record<ExecLogSource, string> = {
    user: '界面',
    ai: 'AI 助手',
    cli: '命令行',
    mcp: 'MCP',
};

const ACTION_LABEL: Partial<Record<ExecLogEntry['action'], string>> = {
    explain: '执行计划',
    analyze: '执行并分析',
    sync: '同步到数据库',
    edit: '编辑表数据',
    export: '导出',
    import: '导入数据',
    commit: '提交',
    rollback: '回滚',
};

const TX_LABEL: Record<NonNullable<ExecLogEntry['tx']>['state'], string> = {
    auto: '自动提交',
    open: '未提交',
    committed: '已提交',
    rolledBack: '已回滚',
};

const timeText = (at: number) => {
    const d = new Date(at);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

const preview = (sql?: string) => {
    const text = (sql ?? '').replace(/\s+/g, ' ').trim();
    return text.length > 300 ? `${text.slice(0, 300)}…` : text;
};

const rowsText = (e: ExecLogEntry) =>
    e.rows !== undefined
        ? `${e.rows}`
        : e.returned !== undefined
          ? `读 ${e.returned}`
          : '';

const StatusCell: React.FC<{ entry: ExecLogEntry }> = ({ entry }) => {
    const tx = entry.tx?.state;
    return (
        <div className="flex flex-col gap-0.5">
            <span className={entry.ok ? 'text-emerald-700' : 'text-red-600'}>
                {entry.ok ? '成功' : '失败'}
            </span>
            {tx && (tx !== 'auto' || entry.ok) ? (
                <span
                    className={cn(
                        'text-muted-foreground',
                        tx === 'open' && 'text-amber-600',
                        tx === 'rolledBack' && 'text-orange-600'
                    )}
                >
                    {TX_LABEL[tx]}
                </span>
            ) : null}
        </div>
    );
};

export interface ExecLogDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    projectId?: string;
}

export const ExecLogDialog: React.FC<ExecLogDialogProps> = ({
    open,
    onOpenChange,
    projectId,
}) => {
    const execLog = desktopBridge?.execLog;
    const [project, setProject] = useState(projectId ? CURRENT : ALL);
    const [connection, setConnection] = useState(ALL);
    const [source, setSource] = useState<ExecLogSource | typeof ALL>(ALL);
    const [search, setSearch] = useState('');
    const [keyword, setKeyword] = useState('');
    const [page, setPage] = useState<ExecLogPage>();
    const [error, setError] = useState<string>();
    const [loading, setLoading] = useState(false);

    useEffect(() => {
        const timer = setTimeout(() => setKeyword(search.trim()), 300);
        return () => clearTimeout(timer);
    }, [search]);

    const projectFilter =
        project === CURRENT ? projectId : project === ALL ? undefined : project;

    const load = useCallback(
        async (before?: number) => {
            if (!execLog) return;
            setLoading(true);
            try {
                const next = await execLog.list({
                    before,
                    limit: PAGE,
                    projectId: projectFilter,
                    connectionId: connection === ALL ? undefined : connection,
                    source: source === ALL ? undefined : source,
                    search: keyword || undefined,
                });
                setPage((prev) => {
                    if (!before || !prev) return next;
                    const seen = new Set(prev.entries.map((e) => e.id));
                    return {
                        ...next,
                        entries: [
                            ...prev.entries,
                            ...next.entries.filter((e) => !seen.has(e.id)),
                        ],
                    };
                });
                setError(undefined);
            } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
            } finally {
                setLoading(false);
            }
        },
        [execLog, projectFilter, connection, source, keyword]
    );

    useEffect(() => {
        if (open) load();
    }, [open, load]);

    const entries = page?.entries ?? [];
    const otherProjects = (page?.projects ?? []).filter(
        (p) => p.id !== projectId
    );

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                className="flex h-[80vh] max-w-6xl flex-col"
                showClose
                data-testid="exec-log-dialog"
            >
                <DialogHeader>
                    <DialogTitle>执行日志</DialogTitle>
                    <DialogDescription>
                        本机记录界面、AI 助手、命令行和 MCP
                        的每次执行（语句、发起方、耗时、影响行数、提交或回滚），不记查询结果；保留
                        90 天。
                    </DialogDescription>
                </DialogHeader>
                <div className="flex shrink-0 flex-wrap items-center gap-2 text-xs">
                    <Select
                        value={project}
                        onValueChange={(v) => {
                            setProject(v);
                            setConnection(ALL);
                        }}
                    >
                        <SelectTrigger
                            className="h-7 w-44 text-xs"
                            data-testid="exec-log-project"
                        >
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {projectId ? (
                                <SelectItem value={CURRENT}>
                                    当前项目
                                </SelectItem>
                            ) : null}
                            <SelectItem value={ALL}>全部项目</SelectItem>
                            {otherProjects.map((p) => (
                                <SelectItem key={p.id} value={p.id}>
                                    {p.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <Select value={connection} onValueChange={setConnection}>
                        <SelectTrigger
                            className="h-7 w-44 text-xs"
                            data-testid="exec-log-connection"
                        >
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value={ALL}>全部连接</SelectItem>
                            {(page?.connections ?? []).map((c) => (
                                <SelectItem key={c.id} value={c.id}>
                                    {!projectFilter && c.projectName
                                        ? `${c.name}（${c.projectName}）`
                                        : c.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <Select
                        value={source}
                        onValueChange={(v) =>
                            setSource(v as ExecLogSource | typeof ALL)
                        }
                    >
                        <SelectTrigger
                            className="h-7 w-32 text-xs"
                            data-testid="exec-log-source"
                        >
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value={ALL}>全部发起方</SelectItem>
                            {(Object.keys(SOURCE_LABEL) as ExecLogSource[]).map(
                                (s) => (
                                    <SelectItem key={s} value={s}>
                                        {SOURCE_LABEL[s]}
                                    </SelectItem>
                                )
                            )}
                        </SelectContent>
                    </Select>
                    <div className="relative w-56">
                        <Search className="absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                        <Input
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="搜索语句"
                            className="h-7 pl-7 text-xs"
                            data-testid="exec-log-search"
                        />
                    </div>
                    <Button
                        variant="ghost"
                        className="ml-auto h-7 px-2 text-xs"
                        disabled={loading}
                        onClick={() => load()}
                        data-testid="exec-log-refresh"
                    >
                        <RefreshCw className="mr-1 size-3.5" />
                        刷新
                    </Button>
                </div>
                <div className="min-h-0 flex-1 overflow-auto rounded-sm border text-xs">
                    <table className="w-full table-fixed border-collapse">
                        <thead className="sticky top-0 bg-muted text-left text-muted-foreground">
                            <tr>
                                <th className="w-36 px-2 py-1 font-normal">
                                    时间
                                </th>
                                <th className="w-20 px-2 py-1 font-normal">
                                    发起方
                                </th>
                                <th className="w-28 px-2 py-1 font-normal">
                                    项目
                                </th>
                                <th className="w-36 px-2 py-1 font-normal">
                                    连接
                                </th>
                                <th className="px-2 py-1 font-normal">语句</th>
                                <th className="w-16 px-2 py-1 text-right font-normal">
                                    耗时
                                </th>
                                <th className="w-16 px-2 py-1 text-right font-normal">
                                    影响行数
                                </th>
                                <th className="w-20 px-2 py-1 font-normal">
                                    状态
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {entries.map((e) => (
                                <tr
                                    key={e.id}
                                    data-testid="exec-log-row"
                                    data-source={e.source}
                                    data-action={e.action}
                                    data-tx={e.tx?.state ?? ''}
                                    data-ok={e.ok ? 'true' : 'false'}
                                    className="border-t align-top hover:bg-accent/40"
                                >
                                    <td className="px-2 py-1 text-muted-foreground">
                                        {timeText(e.at)}
                                    </td>
                                    <td className="px-2 py-1">
                                        {SOURCE_LABEL[e.source] ?? e.source}
                                    </td>
                                    <td
                                        className="truncate px-2 py-1"
                                        title={e.projectName}
                                    >
                                        {e.projectName ?? ''}
                                    </td>
                                    <td
                                        className="truncate px-2 py-1"
                                        title={[e.connectionName, e.database]
                                            .filter(Boolean)
                                            .join(' / ')}
                                    >
                                        {isConnectionEnv(e.env) ? (
                                            <span className="mr-1 text-muted-foreground">
                                                [{connectionEnvLabel[e.env]}]
                                            </span>
                                        ) : null}
                                        {e.connectionName ?? ''}
                                    </td>
                                    <td className="px-2 py-1">
                                        {ACTION_LABEL[e.action] ? (
                                            <span className="mr-1 rounded-sm bg-muted px-1 text-muted-foreground">
                                                {ACTION_LABEL[e.action]}
                                            </span>
                                        ) : null}
                                        <span
                                            className="break-all font-mono"
                                            title={e.sql}
                                        >
                                            {preview(e.sql)}
                                        </span>
                                        {e.reason ? (
                                            <div className="text-orange-600">
                                                {e.reason}
                                            </div>
                                        ) : null}
                                        {e.file ? (
                                            <div className="text-muted-foreground">
                                                导出到 {e.file}
                                            </div>
                                        ) : null}
                                        {e.error ? (
                                            <div
                                                className="line-clamp-2 text-red-600"
                                                title={e.error}
                                            >
                                                {e.error}
                                            </div>
                                        ) : null}
                                    </td>
                                    <td className="px-2 py-1 text-right tabular-nums">
                                        {e.ms !== undefined
                                            ? `${(e.ms / 1000).toFixed(2)} 秒`
                                            : ''}
                                    </td>
                                    <td className="px-2 py-1 text-right tabular-nums">
                                        {rowsText(e)}
                                    </td>
                                    <td className="px-2 py-1">
                                        <StatusCell entry={e} />
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {error ? (
                        <div className="p-3 text-red-600">{error}</div>
                    ) : entries.length === 0 && !loading ? (
                        <div className="p-3 text-muted-foreground">
                            没有符合条件的记录。
                        </div>
                    ) : null}
                    {page?.more ? (
                        <div className="p-2 text-center">
                            <Button
                                variant="ghost"
                                className="h-7 text-xs"
                                disabled={loading}
                                data-testid="exec-log-more"
                                onClick={() =>
                                    load(entries[entries.length - 1]?.at)
                                }
                            >
                                加载更多
                            </Button>
                        </div>
                    ) : null}
                </div>
            </DialogContent>
        </Dialog>
    );
};
