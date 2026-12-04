import React from 'react';
import { EllipsisVertical, Network, Plus } from 'lucide-react';
import { Button } from '@/components/button/button';
import { Badge } from '@/components/badge/badge';
import { ScrollArea } from '@/components/scroll-area/scroll-area';
import { EmptyState } from '@/components/empty-state/empty-state';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/dropdown-menu/dropdown-menu';
import { ListItemHeaderButton } from '../list-item-header-button/list-item-header-button';
import { useChartDB } from '@/hooks/use-chartdb';
import { cn } from '@/lib/utils';
import {
    ER_VIEW_KIND_LABEL,
    useActiveErView,
    useErViewList,
} from '../../er-views/er-view-store';
import { useErViewActions } from '../../er-views/use-er-view-actions';

export const ErViewsSection: React.FC = () => {
    const { views } = useErViewList();
    const active = useActiveErView();
    const { tables, readonly } = useChartDB();
    const { openView, exitView, createView, editView, deleteView } =
        useErViewActions();
    const tableIds = new Set(tables.map((t) => t.id));

    return (
        <section
            className="flex flex-1 flex-col overflow-hidden px-2"
            data-vaul-no-drag
        >
            {!readonly ? (
                <div className="grid grid-cols-2 gap-2 py-1">
                    <Button
                        variant="secondary"
                        className="h-8 gap-1 px-2 text-xs"
                        disabled={tables.length === 0}
                        onClick={() => createView('logical')}
                    >
                        <Plus className="size-3.5" />
                        新建逻辑视图
                    </Button>
                    <Button
                        variant="secondary"
                        className="h-8 gap-1 px-2 text-xs"
                        disabled={tables.length === 0}
                        onClick={() => createView('physical')}
                    >
                        <Plus className="size-3.5" />
                        新建物理视图
                    </Button>
                </div>
            ) : null}
            <div className="flex flex-1 flex-col overflow-hidden">
                <ScrollArea className="h-full">
                    {views.length === 0 ? (
                        <EmptyState
                            title="还没有 ER 视图"
                            description="视图保存一组表的 ER 图。逻辑视图显示备注名，物理视图显示表名、字段和类型。"
                            className="mt-20"
                        />
                    ) : (
                        <div className="flex flex-col gap-1 py-1">
                            {views.map((view) => {
                                const count = view.tableIds.filter((id) =>
                                    tableIds.has(id)
                                ).length;
                                const isActive = active?.id === view.id;
                                return (
                                    <div
                                        key={view.id}
                                        data-view-id={view.id}
                                        className={cn(
                                            'group flex h-10 cursor-pointer items-center gap-2 rounded-md border px-2 hover:bg-accent',
                                            isActive &&
                                                'border-primary bg-primary/5'
                                        )}
                                        onClick={() =>
                                            isActive
                                                ? exitView()
                                                : openView(view)
                                        }
                                        title={
                                            isActive
                                                ? '点击退出视图'
                                                : '点击打开视图'
                                        }
                                    >
                                        <Network className="size-4 shrink-0 text-muted-foreground" />
                                        <span className="min-w-0 flex-1 truncate text-sm font-medium">
                                            {view.name}
                                        </span>
                                        <Badge
                                            variant={
                                                view.kind === 'logical'
                                                    ? 'default'
                                                    : 'secondary'
                                            }
                                            className="shrink-0 px-1.5 text-[10px]"
                                        >
                                            {ER_VIEW_KIND_LABEL[view.kind]}
                                        </Badge>
                                        <span className="shrink-0 text-xs text-muted-foreground">
                                            {count}
                                        </span>
                                        <div
                                            onClick={(e) => e.stopPropagation()}
                                        >
                                            <DropdownMenu>
                                                <DropdownMenuTrigger>
                                                    <ListItemHeaderButton>
                                                        <EllipsisVertical />
                                                    </ListItemHeaderButton>
                                                </DropdownMenuTrigger>
                                                <DropdownMenuContent className="min-w-32">
                                                    <DropdownMenuItem
                                                        onClick={() =>
                                                            openView(view)
                                                        }
                                                    >
                                                        打开
                                                    </DropdownMenuItem>
                                                    {!readonly ? (
                                                        <>
                                                            <DropdownMenuItem
                                                                onClick={() =>
                                                                    editView(
                                                                        view
                                                                    )
                                                                }
                                                            >
                                                                编辑...
                                                            </DropdownMenuItem>
                                                            <DropdownMenuSeparator />
                                                            <DropdownMenuItem
                                                                className="!text-red-700"
                                                                onClick={() =>
                                                                    deleteView(
                                                                        view
                                                                    )
                                                                }
                                                            >
                                                                删除
                                                            </DropdownMenuItem>
                                                        </>
                                                    ) : null}
                                                </DropdownMenuContent>
                                            </DropdownMenu>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </ScrollArea>
            </div>
        </section>
    );
};
