import React, { useMemo, useState } from 'react';
import {
    ArrowDownToLine,
    Bot,
    ChevronRight,
    Database,
    GitCompareArrows,
    KeyRound,
    MonitorDown,
    MoreHorizontal,
    Pencil,
    Plus,
    RefreshCw,
    SquareTerminal,
    Trash2,
    TriangleAlert,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import {
    connectionEnvLabel,
    connectionEnvStyle,
} from '@/lib/desktop/connection-env';
import { toProjectConnection } from '@/lib/desktop/project/project-file';
import { Button } from '@/components/button/button';
import { ScrollArea } from '@/components/scroll-area/scroll-area';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/dropdown-menu/dropdown-menu';
import { useChartDB } from '@/hooks/use-chartdb';
import { useDialog } from '@/hooks/use-dialog';
import { useAlert } from '@/context/alert-context/alert-context';
import { supportsDirectConnect } from '@/lib/desktop/desktop-bridge';
import { databaseTypeToLabelMap } from '@/lib/databases';
import {
    deleteProfile,
    listJoinableLocalProfiles,
    setLastUsedProfileId,
    useConnectionProfiles,
    useConnectionStatus,
    type ConnectionProfile,
} from '@/lib/desktop/connection-profiles';
import {
    forgetTabConnection,
    openTab,
    tabIdsOfConnection,
} from '@/lib/desktop/query/query-tabs-store';
import {
    confirmPendingTransactions,
    pendingTabIds,
} from '@/lib/desktop/query/query-tx-store';
import { clearCatalog } from '@/lib/desktop/query/catalog-store';
import { Input } from '@/components/input/input';
import { ObjectTree } from './object-tree';
import { ConnectionEditDialog } from './connection-edit-dialog';
import { LocalConnectionsDialog } from './local-connections-dialog';

const describe = (profile: ConnectionProfile) =>
    `${profile.host}${profile.port ? `:${profile.port}` : ''}${
        profile.database ? ` / ${profile.database}` : ''
    }`;

export const ConnectionsSection: React.FC = () => {
    const { databaseType } = useChartDB();
    const { openImportDatabaseDialog, openCompareDatabaseDialog } = useDialog();
    const { showAlert } = useAlert();
    const profiles = useConnectionProfiles(databaseType);
    const status = useConnectionStatus(databaseType, profiles);
    const [editing, setEditing] = useState<{
        open: boolean;
        profile?: ConnectionProfile;
    }>({ open: false });
    const [joining, setJoining] = useState(false);
    const [expanded, setExpanded] = useState<Record<string, boolean>>({});
    const [filters, setFilters] = useState<Record<string, string>>({});
    const toggleExpanded = (id: string) =>
        setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
    const joinable = useMemo(
        () => listJoinableLocalProfiles(databaseType),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [databaseType, profiles, joining]
    );

    const supported = supportsDirectConnect(databaseType);

    const importFrom = (profile: ConnectionProfile) => {
        setLastUsedProfileId(databaseType, profile.id);
        openImportDatabaseDialog({
            databaseType,
            importMethods: ['query'],
            initialImportMethod: 'query',
        });
    };

    const compareWith = (profile: ConnectionProfile) => {
        setLastUsedProfileId(databaseType, profile.id);
        openCompareDatabaseDialog();
    };

    const remove = async (profile: ConnectionProfile) => {
        const pending = pendingTabIds(tabIdsOfConnection(profile.id));
        if (!(await confirmPendingTransactions(pending, '删除连接'))) return;
        showAlert({
            title: '删除连接',
            description: `确定删除连接「${profile.name}」吗？会删除项目里的连接信息和本机保存的密码，不会影响数据库。`,
            actionLabel: '删除',
            closeLabel: '取消',
            onAction: async () => {
                await deleteProfile(databaseType, profile.id);
                forgetTabConnection(profile.id);
                clearCatalog(profile.id);
            },
        });
    };

    return (
        <section
            className="flex flex-1 flex-col overflow-hidden px-2"
            data-testid="connections-section"
        >
            <div className="flex items-center justify-between gap-2 py-1">
                <span className="text-sm font-semibold">数据库</span>
                <div className="flex gap-1.5">
                    {supported && joinable.length ? (
                        <Button
                            variant="outline"
                            className="h-8 gap-1 p-2 text-xs"
                            title="把本机保存过的同类型连接加入项目"
                            onClick={() => setJoining(true)}
                        >
                            <MonitorDown className="size-4" />
                            本机连接（{joinable.length}）
                        </Button>
                    ) : null}
                    <Button
                        variant="secondary"
                        className="h-8 gap-1 p-2 text-xs"
                        disabled={!supported}
                        onClick={() => setEditing({ open: true })}
                    >
                        <Plus className="size-4" />
                        新建连接
                    </Button>
                </div>
            </div>

            {!supported ? (
                <div className="mt-10 px-4 text-center text-sm text-muted-foreground">
                    {databaseTypeToLabelMap[databaseType]} 暂不支持直连数据库。
                </div>
            ) : profiles.length === 0 ? (
                <div className="mt-16 flex flex-col items-center gap-3 px-4 text-center">
                    <Database className="size-10 text-muted-foreground" />
                    <div className="text-sm font-medium">还没有数据库连接</div>
                    <div className="text-xs text-muted-foreground">
                        可以添加多个连接（如开发、测试、生产），用来导入表结构或对比结构差异。
                    </div>
                    <Button
                        size="sm"
                        onClick={() => setEditing({ open: true })}
                    >
                        <Plus className="mr-1 size-4" />
                        新建连接
                    </Button>
                </div>
            ) : (
                <ScrollArea className="h-full">
                    <div className="flex flex-col gap-1.5 pb-2">
                        {profiles.map((profile) => {
                            const saved = toProjectConnection(profile);
                            const local = status[profile.id];
                            return (
                                <div
                                    key={profile.id}
                                    data-connection={profile.name}
                                    data-env={saved.env}
                                    className={cn(
                                        'rounded-md border p-2',
                                        connectionEnvStyle[saved.env].border
                                    )}
                                >
                                    <div className="flex items-center gap-2">
                                        <button
                                            type="button"
                                            aria-label={
                                                expanded[profile.id]
                                                    ? '收起对象'
                                                    : '浏览对象'
                                            }
                                            title={
                                                expanded[profile.id]
                                                    ? '收起对象'
                                                    : '浏览库里的表、视图和函数'
                                            }
                                            className="flex shrink-0 items-center gap-1 rounded-sm text-muted-foreground hover:text-foreground"
                                            onClick={() =>
                                                toggleExpanded(profile.id)
                                            }
                                        >
                                            <ChevronRight
                                                className={cn(
                                                    'size-3.5 transition-transform',
                                                    expanded[profile.id] &&
                                                        'rotate-90'
                                                )}
                                            />
                                            <Database className="size-4" />
                                        </button>
                                        <span className="truncate text-sm font-medium">
                                            {profile.name}
                                        </span>
                                        <span
                                            className={cn(
                                                'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium',
                                                connectionEnvStyle[saved.env]
                                                    .badge
                                            )}
                                        >
                                            {connectionEnvLabel[saved.env]}
                                        </span>
                                        {saved.readOnly ? (
                                            <span className="shrink-0 rounded border px-1 py-0.5 text-[10px] text-muted-foreground">
                                                只读
                                            </span>
                                        ) : null}
                                        {local?.hasPassword ? (
                                            <span title="已在本机记住密码">
                                                <KeyRound className="size-3.5 shrink-0 text-muted-foreground" />
                                            </span>
                                        ) : null}
                                        {local?.ai ? (
                                            <span
                                                title={`已允许 AI 使用；${
                                                    local.aiOptions?.sampleRows
                                                        ? `查询结果带前 ${local.aiOptions.sampleRows} 行发给 AI`
                                                        : '查询结果不带行数据'
                                                }${local.aiOptions?.autoRun ? '；只读查询自动执行' : ''}`}
                                            >
                                                <Bot className="size-3.5 shrink-0 text-muted-foreground" />
                                            </span>
                                        ) : null}
                                        {local?.cli ? (
                                            <span title="已允许命令行使用">
                                                <SquareTerminal className="size-3.5 shrink-0 text-muted-foreground" />
                                            </span>
                                        ) : null}
                                        {local?.stale ? (
                                            <span title="连接信息被改过，之前的授权已失效，请在编辑里重新授权">
                                                <TriangleAlert className="size-3.5 shrink-0 text-amber-600" />
                                            </span>
                                        ) : null}
                                        <div className="flex-1" />
                                        <DropdownMenu>
                                            <DropdownMenuTrigger asChild>
                                                <Button
                                                    variant="ghost"
                                                    className="size-7 p-0"
                                                    aria-label="更多操作"
                                                >
                                                    <MoreHorizontal className="size-4" />
                                                </Button>
                                            </DropdownMenuTrigger>
                                            <DropdownMenuContent align="end">
                                                <DropdownMenuItem
                                                    onClick={() =>
                                                        setEditing({
                                                            open: true,
                                                            profile,
                                                        })
                                                    }
                                                >
                                                    <Pencil className="mr-2 size-4" />
                                                    编辑
                                                </DropdownMenuItem>
                                                <DropdownMenuSeparator />
                                                <DropdownMenuItem
                                                    className="text-red-600"
                                                    onClick={() =>
                                                        void remove(profile)
                                                    }
                                                >
                                                    <Trash2 className="mr-2 size-4" />
                                                    删除
                                                </DropdownMenuItem>
                                            </DropdownMenuContent>
                                        </DropdownMenu>
                                    </div>
                                    <div
                                        className="mt-0.5 truncate pl-6 text-xs text-muted-foreground"
                                        title={describe(profile)}
                                    >
                                        {describe(profile)}
                                    </div>
                                    <div className="mt-2 grid grid-cols-2 gap-1.5 pl-6">
                                        <Button
                                            className="col-span-2 h-7 gap-1 px-2 text-xs"
                                            title="用这个连接新建查询标签，写 SQL 并执行"
                                            data-testid="connection-new-query"
                                            onClick={() =>
                                                openTab({
                                                    connectionId: profile.id,
                                                })
                                            }
                                        >
                                            <SquareTerminal className="size-3.5" />
                                            新建查询
                                        </Button>
                                        <Button
                                            variant="outline"
                                            className="h-7 gap-1 px-2 text-xs"
                                            onClick={() => importFrom(profile)}
                                        >
                                            <ArrowDownToLine className="size-3.5" />
                                            导入结构
                                        </Button>
                                        <Button
                                            variant="outline"
                                            className="h-7 gap-1 px-2 text-xs"
                                            onClick={() => compareWith(profile)}
                                        >
                                            <GitCompareArrows className="size-3.5" />
                                            对比结构
                                        </Button>
                                    </div>
                                    {expanded[profile.id] ? (
                                        <div className="mt-2 border-t pt-1.5">
                                            <div className="flex items-center gap-1">
                                                <Input
                                                    value={
                                                        filters[profile.id] ??
                                                        ''
                                                    }
                                                    placeholder="筛选表、视图、函数"
                                                    className="h-7 text-xs"
                                                    onChange={(e) =>
                                                        setFilters((prev) => ({
                                                            ...prev,
                                                            [profile.id]:
                                                                e.target.value,
                                                        }))
                                                    }
                                                />
                                                <Button
                                                    variant="ghost"
                                                    className="size-7 shrink-0 p-0"
                                                    title="重新读取"
                                                    aria-label="刷新对象"
                                                    onClick={() =>
                                                        clearCatalog(profile.id)
                                                    }
                                                >
                                                    <RefreshCw className="size-3.5" />
                                                </Button>
                                                <Button
                                                    variant="ghost"
                                                    className="size-7 shrink-0 p-0"
                                                    title="用这个连接新建查询"
                                                    aria-label="新建查询"
                                                    onClick={() =>
                                                        openTab({
                                                            connectionId:
                                                                profile.id,
                                                        })
                                                    }
                                                >
                                                    <SquareTerminal className="size-3.5" />
                                                </Button>
                                            </div>
                                            <ObjectTree
                                                profile={profile}
                                                databaseType={databaseType}
                                                filter={
                                                    filters[profile.id] ?? ''
                                                }
                                            />
                                        </div>
                                    ) : null}
                                </div>
                            );
                        })}
                    </div>
                </ScrollArea>
            )}

            <ConnectionEditDialog
                open={editing.open}
                profile={editing.profile}
                localStatus={
                    editing.profile ? status[editing.profile.id] : undefined
                }
                databaseType={databaseType}
                onOpenChange={(open) => {
                    if (!open && editing.profile) {
                        clearCatalog(editing.profile.id);
                    }
                    setEditing((prev) => ({ ...prev, open }));
                }}
            />
            {joining ? (
                <LocalConnectionsDialog
                    open
                    databaseType={databaseType}
                    candidates={joinable}
                    onOpenChange={setJoining}
                />
            ) : null}
        </section>
    );
};
