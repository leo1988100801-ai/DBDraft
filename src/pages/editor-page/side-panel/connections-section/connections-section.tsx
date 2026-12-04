import React, { useState } from 'react';
import {
    ArrowDownToLine,
    Database,
    GitCompareArrows,
    KeyRound,
    MoreHorizontal,
    Pencil,
    Plus,
    Trash2,
} from 'lucide-react';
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
    looksLikeProduction,
    setLastUsedProfileId,
    useConnectionProfiles,
    type ConnectionProfile,
} from '@/lib/desktop/connection-profiles';
import { ConnectionEditDialog } from './connection-edit-dialog';

const describe = (profile: ConnectionProfile) =>
    `${profile.host}${profile.port ? `:${profile.port}` : ''}${
        profile.database ? ` / ${profile.database}` : ''
    }`;

export const ConnectionsSection: React.FC = () => {
    const { databaseType } = useChartDB();
    const { openImportDatabaseDialog, openCompareDatabaseDialog } = useDialog();
    const { showAlert } = useAlert();
    const profiles = useConnectionProfiles(databaseType);
    const [editing, setEditing] = useState<{
        open: boolean;
        profile?: ConnectionProfile;
    }>({ open: false });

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

    const remove = (profile: ConnectionProfile) =>
        showAlert({
            title: '删除连接',
            description: `确定删除连接「${profile.name}」吗？只删除项目里保存的连接信息，不会影响数据库。`,
            actionLabel: '删除',
            closeLabel: '取消',
            onAction: () => deleteProfile(databaseType, profile.id),
        });

    return (
        <section
            className="flex flex-1 flex-col overflow-hidden px-2"
            data-testid="connections-section"
        >
            <div className="flex items-center justify-between gap-2 py-1">
                <span className="text-sm font-semibold">数据库连接</span>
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
                            const prod = looksLikeProduction(profile.name);
                            return (
                                <div
                                    key={profile.id}
                                    data-connection={profile.name}
                                    className={
                                        prod
                                            ? 'rounded-md border border-red-300 p-2'
                                            : 'rounded-md border p-2'
                                    }
                                >
                                    <div className="flex items-center gap-2">
                                        <Database className="size-4 shrink-0 text-muted-foreground" />
                                        <span className="truncate text-sm font-medium">
                                            {profile.name}
                                        </span>
                                        {prod ? (
                                            <span className="shrink-0 rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-medium text-white">
                                                生产环境
                                            </span>
                                        ) : null}
                                        {profile.encryptedPassword ? (
                                            <span title="已在本机记住密码">
                                                <KeyRound className="size-3.5 shrink-0 text-muted-foreground" />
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
                                                        remove(profile)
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
                                </div>
                            );
                        })}
                    </div>
                </ScrollArea>
            )}

            <ConnectionEditDialog
                open={editing.open}
                profile={editing.profile}
                databaseType={databaseType}
                onOpenChange={(open) =>
                    setEditing((prev) => ({ ...prev, open }))
                }
            />
        </section>
    );
};
