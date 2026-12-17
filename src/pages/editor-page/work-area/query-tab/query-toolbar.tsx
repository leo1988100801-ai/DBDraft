import React, {
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from 'react';
import {
    Check,
    ChevronDown,
    Ellipsis,
    FolderOpen,
    History,
    ListTree,
    Loader2,
    Play,
    PlayCircle,
    Save,
    Square,
    Star,
    Undo2,
    WandSparkles,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/button/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/components/dropdown-menu/dropdown-menu';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/select/select';
import {
    connectionEnvLabel,
    connectionEnvStyle,
} from '@/lib/desktop/connection-env';
import { toProjectConnection } from '@/lib/desktop/project/project-file';
import type { ConnectionProfile } from '@/lib/desktop/connection-profiles';
import type { QueryRun } from '@/lib/desktop/query/query-run-store';
import type { TabTransaction } from '@/lib/desktop/query/query-tx-store';

export interface QueryToolbarProps {
    profiles: ConnectionProfile[];
    profile?: ConnectionProfile;
    database?: string;
    run?: QueryRun;
    onSelectConnection: (id: string) => void;
    onExecute: () => void;
    onExecuteAll: () => void;
    onCancel: () => void;
    onExplain: (analyze: boolean) => void;
    /** 不支持实际执行并分析时的原因 */
    analyzeUnsupported?: string;
    onFormat: () => void;
    onFavorite: () => void;
    /** 标签关联的 SQL 文件 */
    filePath?: string;
    onOpenFile: () => void;
    onSaveFile: (saveAs: boolean) => void;
    historyOpen: boolean;
    onToggleHistory: () => void;
    /** 提交方式：manual 手动提交，auto 自动提交，none 数据库没有事务（ClickHouse）；不显示时为空 */
    commitMode?: 'manual' | 'auto' | 'none';
    onCommitModeChange?: (mode: 'manual' | 'auto') => void;
    /** 标签上的事务状态 */
    transaction?: TabTransaction;
    onCommit?: () => void;
    onRollback?: () => void;
}

/** 窗口变窄时依次收进“更多”的按钮 */
const COLLAPSE_ORDER = [
    'format',
    'favorite',
    'open',
    'save',
    'explain',
    'executeAll',
    'history',
] as const;
type CollapsibleKey = (typeof COLLAPSE_ORDER)[number];

/** 与工具栏的 gap-1.5 一致 */
const GAP = 6;

const Elapsed: React.FC<{ since: number }> = ({ since }) => {
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 200);
        return () => clearInterval(timer);
    }, []);
    return <>{((now - since) / 1000).toFixed(1)} 秒</>;
};

const Shortcut: React.FC<{ keys: string }> = ({ keys }) => (
    <span className="ml-auto pl-4 text-muted-foreground">{keys}</span>
);

export const QueryToolbar: React.FC<QueryToolbarProps> = ({
    profiles,
    profile,
    database,
    run,
    onSelectConnection,
    onExecute,
    onExecuteAll,
    onCancel,
    onExplain,
    analyzeUnsupported,
    onFormat,
    onFavorite,
    filePath,
    onOpenFile,
    onSaveFile,
    historyOpen,
    onToggleHistory,
    commitMode,
    onCommitModeChange,
    transaction,
    onCommit,
    onRollback,
}) => {
    const saved = profile ? toProjectConnection(profile) : undefined;
    const running = run?.status === 'running';
    const pending = !!transaction?.open;
    const ending = !!transaction?.ending;

    const barRef = useRef<HTMLDivElement>(null);
    const spacerRef = useRef<HTMLDivElement>(null);
    const moreRef = useRef<HTMLButtonElement>(null);
    const itemEls = useRef(new Map<CollapsibleKey, HTMLElement>());
    const widths = useRef(new Map<CollapsibleKey | 'more', number>());
    const [collapsed, setCollapsed] = useState(0);
    const collapsedRef = useRef(collapsed);
    collapsedRef.current = collapsed;

    const register = useCallback(
        (key: CollapsibleKey) => (el: HTMLElement | null) => {
            if (el) itemEls.current.set(key, el);
            else itemEls.current.delete(key);
        },
        []
    );

    const fit = useCallback(() => {
        const bar = barRef.current;
        const spacer = spacerRef.current;
        if (!bar || !spacer) return;
        itemEls.current.forEach((el, key) =>
            widths.current.set(key, el.offsetWidth)
        );
        if (moreRef.current) {
            widths.current.set('more', moreRef.current.offsetWidth);
        }
        const count = collapsedRef.current;
        if (bar.scrollWidth > bar.clientWidth) {
            if (count < COLLAPSE_ORDER.length) setCollapsed(count + 1);
            return;
        }
        if (count === 0) return;
        const width = widths.current.get(COLLAPSE_ORDER[count - 1]);
        if (width === undefined) return;
        const freedByMore =
            count === 1 ? (widths.current.get('more') ?? 0) + GAP : 0;
        if (spacer.offsetWidth >= width + GAP - freedByMore + 1) {
            setCollapsed(count - 1);
        }
    }, []);

    useLayoutEffect(fit);

    useEffect(() => {
        const bar = barRef.current;
        if (!bar) return;
        const observer = new ResizeObserver(fit);
        observer.observe(bar);
        return () => observer.disconnect();
    }, [fit]);

    const hidden = new Set<CollapsibleKey>(COLLAPSE_ORDER.slice(0, collapsed));
    const saveTitle = filePath
        ? `保存到 ${filePath}（光标在编辑器里时 Ctrl+S）`
        : '保存成 SQL 文件，第一次保存时选择位置（光标在编辑器里时 Ctrl+S）';

    return (
        <div
            ref={barRef}
            data-env={saved?.env}
            className={cn(
                'flex h-9 shrink-0 items-center gap-1.5 overflow-hidden border-b px-2',
                saved && saved.env !== 'dev' && 'border-b-2',
                saved && connectionEnvStyle[saved.env].border
            )}
        >
            <Select
                value={profile?.id ?? ''}
                onValueChange={onSelectConnection}
                disabled={running}
            >
                <SelectTrigger
                    className={cn(
                        'h-7 w-48 text-xs',
                        collapsed === COLLAPSE_ORDER.length
                            ? 'min-w-0 shrink'
                            : 'shrink-0'
                    )}
                    aria-label="选择连接"
                >
                    <SelectValue placeholder="选择连接" />
                </SelectTrigger>
                <SelectContent>
                    {profiles.map((p) => {
                        const env = toProjectConnection(p).env;
                        return (
                            <SelectItem
                                key={p.id}
                                value={p.id}
                                className="text-xs"
                            >
                                <span className="flex items-center gap-1.5">
                                    <span
                                        className={cn(
                                            'size-2 rounded-full',
                                            connectionEnvStyle[env].badge
                                        )}
                                    />
                                    {p.name}
                                </span>
                            </SelectItem>
                        );
                    })}
                </SelectContent>
            </Select>
            {saved ? (
                <>
                    <span
                        className={cn(
                            'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium',
                            connectionEnvStyle[saved.env].badge
                        )}
                    >
                        {connectionEnvLabel[saved.env]}
                    </span>
                    {saved.readOnly ? (
                        <span
                            className="shrink-0 rounded border px-1 py-0.5 text-[10px] text-muted-foreground"
                            title="只读连接：只能执行查询，数据库端会话也设为只读"
                        >
                            只读
                        </span>
                    ) : null}
                    {database && database !== saved.database ? (
                        <span
                            className="max-w-40 shrink-0 truncate text-xs text-muted-foreground"
                            title={database}
                        >
                            库：{database}
                        </span>
                    ) : null}
                </>
            ) : null}
            <div className="mx-1 h-4 w-px shrink-0 bg-border" />
            <Button
                variant="ghost"
                className="h-7 shrink-0 gap-1 px-2 text-xs"
                disabled={!profile || running}
                title="执行光标所在的语句，有选中内容时执行选中部分（Ctrl+Enter）"
                onClick={onExecute}
            >
                <Play className="size-3.5 text-emerald-600" />
                执行
            </Button>
            {hidden.has('executeAll') ? null : (
                <Button
                    ref={register('executeAll')}
                    variant="ghost"
                    className="h-7 shrink-0 gap-1 px-2 text-xs"
                    disabled={!profile || running}
                    title="依次执行全部语句（Ctrl+Shift+Enter）"
                    onClick={onExecuteAll}
                >
                    <PlayCircle className="size-3.5 text-emerald-600" />
                    执行全部
                </Button>
            )}
            <Button
                variant="ghost"
                className="h-7 shrink-0 gap-1 px-2 text-xs"
                disabled={!running || run?.cancelling}
                title="取消正在执行的语句"
                onClick={onCancel}
            >
                <Square className="size-3.5 text-red-600" />
                取消
            </Button>
            {commitMode === 'none' ? (
                <span
                    className="shrink-0 px-1 text-xs text-muted-foreground"
                    title="ClickHouse 没有事务：写语句执行后立即生效，不能回滚"
                    data-testid="commit-mode-none"
                >
                    不能回滚
                </span>
            ) : commitMode ? (
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            variant="ghost"
                            className="h-7 shrink-0 gap-1 px-2 text-xs"
                            disabled={running}
                            title={
                                commitMode === 'manual'
                                    ? '手动提交：写语句执行后要点“提交”才生效，可以回滚'
                                    : '自动提交：每条语句执行后立即生效'
                            }
                            data-testid="commit-mode"
                            data-mode={commitMode}
                        >
                            {commitMode === 'manual' ? '手动提交' : '自动提交'}
                            <ChevronDown className="size-3" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="text-xs">
                        <DropdownMenuItem
                            className="flex-col items-start text-xs"
                            onClick={() => onCommitModeChange?.('manual')}
                            data-testid="commit-mode-manual"
                        >
                            手动提交{commitMode === 'manual' ? '（当前）' : ''}
                            <span className="text-[11px] text-muted-foreground">
                                写语句前自动开始事务，点“提交”才生效，可以回滚
                            </span>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                            className="flex-col items-start text-xs"
                            disabled={pending}
                            onClick={() => onCommitModeChange?.('auto')}
                            data-testid="commit-mode-auto"
                        >
                            自动提交{commitMode === 'auto' ? '（当前）' : ''}
                            <span className="text-[11px] text-muted-foreground">
                                {pending
                                    ? '有未提交的修改，先提交或回滚'
                                    : '每条语句执行后立即生效'}
                            </span>
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            ) : null}
            {pending ? (
                <>
                    <span
                        className={cn(
                            'shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium',
                            transaction?.failed
                                ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                                : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                        )}
                        title={
                            transaction?.failed
                                ? '事务里有语句出错，PostgreSQL 只能回滚'
                                : '这个标签的修改还没有提交，别的会话看不到'
                        }
                        data-testid="tx-pending"
                    >
                        {transaction?.failed ? '事务出错' : '有未提交的修改'}
                    </span>
                    <Button
                        variant="ghost"
                        className="h-7 shrink-0 gap-1 px-2 text-xs"
                        disabled={running || ending || transaction?.failed}
                        title={
                            transaction?.failed
                                ? '事务里有语句出错，只能回滚'
                                : '提交这个标签的修改'
                        }
                        onClick={onCommit}
                        data-testid="tx-commit"
                    >
                        {transaction?.ending === 'commit' ? (
                            <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                            <Check className="size-3.5 text-emerald-600" />
                        )}
                        提交
                    </Button>
                    <Button
                        variant="ghost"
                        className="h-7 shrink-0 gap-1 px-2 text-xs"
                        disabled={running || ending}
                        title="撤销这个标签未提交的修改"
                        onClick={onRollback}
                        data-testid="tx-rollback"
                    >
                        {transaction?.ending === 'rollback' ? (
                            <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                            <Undo2 className="size-3.5 text-red-600" />
                        )}
                        回滚
                    </Button>
                </>
            ) : null}
            {hidden.has('explain') ? null : (
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            ref={register('explain')}
                            variant="ghost"
                            className="h-7 shrink-0 gap-1 px-2 text-xs"
                            disabled={!profile || running}
                            title="分析光标所在语句（或选中的一条语句）的执行计划"
                        >
                            <ListTree className="size-3.5 text-sky-600" />
                            解释
                            <ChevronDown className="size-3" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="text-xs">
                        <DropdownMenuItem
                            className="text-xs"
                            onClick={() => onExplain(false)}
                        >
                            执行计划
                            <Shortcut keys="Ctrl+Shift+E" />
                        </DropdownMenuItem>
                        <DropdownMenuItem
                            className="flex-col items-start text-xs"
                            disabled={!!analyzeUnsupported}
                            onClick={() => onExplain(true)}
                        >
                            实际执行并分析
                            <span className="text-[11px] text-muted-foreground">
                                {analyzeUnsupported ??
                                    '会真正执行查询，只在只读事务里执行并回滚'}
                            </span>
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
            {hidden.has('format') ? null : (
                <Button
                    ref={register('format')}
                    variant="ghost"
                    className="h-7 shrink-0 gap-1 px-2 text-xs"
                    title="格式化全部，有选中内容时只格式化选中部分（Shift+Alt+F）"
                    onClick={onFormat}
                >
                    <WandSparkles className="size-3.5" />
                    格式化
                </Button>
            )}
            <div ref={spacerRef} className="min-w-0 flex-1" />
            {running ? (
                <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                    <Loader2 className="size-3.5 animate-spin" />
                    {run?.cancelling ? '正在取消…' : '正在执行…'}
                    <Elapsed since={run!.startedAt} />
                </span>
            ) : null}
            {hidden.has('open') ? null : (
                <Button
                    ref={register('open')}
                    variant="ghost"
                    className="size-7 shrink-0 p-0 text-muted-foreground"
                    aria-label="打开 SQL 文件"
                    title="打开 SQL 文件，在新的查询标签里编辑（光标在编辑器里时 Ctrl+O）"
                    onClick={onOpenFile}
                >
                    <FolderOpen className="size-3.5" />
                </Button>
            )}
            {hidden.has('save') ? null : (
                <div
                    ref={register('save')}
                    className="flex shrink-0 items-center text-muted-foreground"
                >
                    <Button
                        variant="ghost"
                        className="h-7 w-6 rounded-r-none p-0"
                        aria-label="保存 SQL 文件"
                        title={saveTitle}
                        onClick={() => onSaveFile(false)}
                    >
                        <Save className="size-3.5" />
                    </Button>
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="ghost"
                                className="h-7 w-4 rounded-l-none px-0"
                                aria-label="更多保存方式"
                            >
                                <ChevronDown className="size-3" />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="text-xs">
                            <DropdownMenuItem
                                className="text-xs"
                                onClick={() => onSaveFile(true)}
                            >
                                另存为...
                                <Shortcut keys="Ctrl+Shift+S" />
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            )}
            {hidden.has('favorite') ? null : (
                <Button
                    ref={register('favorite')}
                    variant="ghost"
                    className="h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground"
                    title="收藏编辑器里的 SQL，有选中内容时只收藏选中部分"
                    onClick={onFavorite}
                >
                    <Star className="size-3.5" />
                    收藏
                </Button>
            )}
            {collapsed > 0 ? (
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            ref={moreRef}
                            variant="ghost"
                            className="size-7 shrink-0 p-0 text-muted-foreground"
                            aria-label="更多"
                            title="更多"
                        >
                            <Ellipsis className="size-3.5" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                        align="end"
                        className="text-xs [&_svg]:size-3.5"
                    >
                        {hidden.has('executeAll') ? (
                            <DropdownMenuItem
                                className="gap-2 text-xs"
                                disabled={!profile || running}
                                onClick={onExecuteAll}
                            >
                                <PlayCircle className="text-emerald-600" />
                                执行全部
                                <Shortcut keys="Ctrl+Shift+Enter" />
                            </DropdownMenuItem>
                        ) : null}
                        {hidden.has('explain') ? (
                            <>
                                <DropdownMenuItem
                                    className="gap-2 text-xs"
                                    disabled={!profile || running}
                                    onClick={() => onExplain(false)}
                                >
                                    <ListTree className="text-sky-600" />
                                    执行计划
                                    <Shortcut keys="Ctrl+Shift+E" />
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    className="gap-2 text-xs"
                                    disabled={
                                        !profile ||
                                        running ||
                                        !!analyzeUnsupported
                                    }
                                    title={
                                        analyzeUnsupported ??
                                        '会真正执行查询，只在只读事务里执行并回滚'
                                    }
                                    onClick={() => onExplain(true)}
                                >
                                    <ListTree className="text-sky-600" />
                                    实际执行并分析
                                </DropdownMenuItem>
                            </>
                        ) : null}
                        {hidden.has('format') ? (
                            <DropdownMenuItem
                                className="gap-2 text-xs"
                                onClick={onFormat}
                            >
                                <WandSparkles />
                                格式化
                                <Shortcut keys="Shift+Alt+F" />
                            </DropdownMenuItem>
                        ) : null}
                        {hidden.has('open') ? (
                            <DropdownMenuItem
                                className="gap-2 text-xs"
                                onClick={onOpenFile}
                            >
                                <FolderOpen />
                                打开 SQL 文件
                                <Shortcut keys="Ctrl+O" />
                            </DropdownMenuItem>
                        ) : null}
                        {hidden.has('save') ? (
                            <>
                                <DropdownMenuItem
                                    className="gap-2 text-xs"
                                    title={saveTitle}
                                    onClick={() => onSaveFile(false)}
                                >
                                    <Save />
                                    保存
                                    <Shortcut keys="Ctrl+S" />
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    className="gap-2 text-xs"
                                    onClick={() => onSaveFile(true)}
                                >
                                    <Save />
                                    另存为...
                                    <Shortcut keys="Ctrl+Shift+S" />
                                </DropdownMenuItem>
                            </>
                        ) : null}
                        {hidden.has('favorite') ? (
                            <DropdownMenuItem
                                className="gap-2 text-xs"
                                onClick={onFavorite}
                            >
                                <Star />
                                收藏
                            </DropdownMenuItem>
                        ) : null}
                        {hidden.has('history') ? (
                            <DropdownMenuItem
                                className="gap-2 text-xs"
                                title="执行历史和收藏（只保存在本机）"
                                onClick={onToggleHistory}
                            >
                                <History />
                                {historyOpen ? '关闭历史' : '历史'}
                            </DropdownMenuItem>
                        ) : null}
                    </DropdownMenuContent>
                </DropdownMenu>
            ) : null}
            {hidden.has('history') ? null : (
                <Button
                    ref={register('history')}
                    variant="ghost"
                    className={cn(
                        'h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground',
                        historyOpen && 'bg-accent'
                    )}
                    aria-pressed={historyOpen}
                    title="执行历史和收藏（只保存在本机）"
                    onClick={onToggleHistory}
                >
                    <History className="size-3.5" />
                    历史
                </Button>
            )}
        </div>
    );
};
