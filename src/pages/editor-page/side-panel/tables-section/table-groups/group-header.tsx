import React, { useMemo } from 'react';
import { useDroppable } from '@dnd-kit/core';
import {
    ChevronDown,
    ChevronRight,
    EllipsisVertical,
    Folder,
    FolderOpen,
    Plus,
    Sparkles,
} from 'lucide-react';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from '@/components/dropdown-menu/dropdown-menu';
import {
    aiTableActions,
    askAiCreateTable,
    groupTarget,
    useAiEntryAvailable,
} from '@/pages/editor-page/ai-panel/ai-entry';
import { ListItemHeaderButton } from '@/pages/editor-page/side-panel/list-item-header-button/list-item-header-button';
import { useChartDB } from '@/hooks/use-chartdb';
import { useErViewActions } from '@/pages/editor-page/er-views/use-er-view-actions';
import { cn } from '@/lib/utils';
import {
    groupDroppableId,
    requestGroupName,
    useGroupText,
    useTableGroups,
} from './use-table-groups';
import { useCreateTable } from '../use-create-table';
import { openDataDictionaryDialog } from '@/dialogs/data-dictionary-dialog/data-dictionary-store';

export interface GroupHeaderProps {
    /** null for the "ungrouped" section */
    group: string | null;
    count: number;
    collapsed: boolean;
    onToggle: () => void;
}

export const GroupHeader: React.FC<GroupHeaderProps> = ({
    group,
    count,
    collapsed,
    onToggle,
}) => {
    const text = useGroupText();
    const { tables } = useChartDB();
    const { showGroupEr: showGroupErView } = useErViewActions();
    const createTable = useCreateTable();
    const aiAvailable = useAiEntryAvailable();
    const {
        renameGroup,
        dissolveGroup,
        groupComment,
        setGroupComment,
        readonly,
    } = useTableGroups();
    const { setNodeRef, isOver } = useDroppable({
        id: groupDroppableId(group),
    });

    const comment = group !== null ? groupComment(group) : '';
    const groupTableIds = useMemo(
        () =>
            group === null
                ? []
                : tables.filter((t) => t.group === group).map((t) => t.id),
        [tables, group]
    );

    const showGroupEr = () => {
        if (group !== null) showGroupErView(group);
    };

    const addTableToGroup = () => {
        if (group === null) return;
        if (collapsed) onToggle();
        createTable({ group });
    };

    const editComment = async () => {
        if (group === null) return;
        const value = await requestGroupName(
            text.commentTitle(group),
            comment,
            {
                placeholder: text.commentPlaceholder,
                allowEmpty: true,
                multiline: true,
            }
        );
        if (value !== null) setGroupComment(group, value);
    };

    return (
        <div
            ref={setNodeRef}
            className={cn(
                'group flex h-8 cursor-pointer select-none items-center gap-1 rounded-md px-1 text-sm font-semibold hover:bg-accent',
                isOver && 'bg-accent ring-1 ring-primary'
            )}
            onClick={onToggle}
            title={comment || undefined}
        >
            {collapsed ? (
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            ) : (
                <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
            )}
            {collapsed ? (
                <Folder className="size-4 shrink-0 text-muted-foreground" />
            ) : (
                <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
            )}
            <span
                className={cn(
                    'min-w-0 truncate',
                    comment ? 'max-w-[55%] shrink-0' : 'flex-1',
                    group === null && 'font-normal text-muted-foreground'
                )}
            >
                {group ?? text.ungrouped}
            </span>
            {comment ? (
                <span className="min-w-0 flex-1 truncate text-xs font-normal text-muted-foreground">
                    {comment}
                </span>
            ) : null}
            <span className="text-xs font-normal text-muted-foreground">
                {count}
            </span>
            {group !== null ? (
                <div onClick={(e) => e.stopPropagation()}>
                    <DropdownMenu>
                        <DropdownMenuTrigger>
                            <ListItemHeaderButton>
                                <EllipsisVertical />
                            </ListItemHeaderButton>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent className="min-w-40">
                            {!readonly ? (
                                <DropdownMenuItem
                                    className="flex justify-between gap-4"
                                    onClick={addTableToGroup}
                                    data-action="group-new-table"
                                >
                                    {text.newTable}
                                    <Plus className="size-3.5" />
                                </DropdownMenuItem>
                            ) : null}
                            <DropdownMenuItem
                                disabled={groupTableIds.length === 0}
                                onClick={showGroupEr}
                            >
                                {text.viewGroupEr}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                                disabled={groupTableIds.length === 0}
                                onClick={() => openDataDictionaryDialog(group)}
                            >
                                导出本组数据字典
                            </DropdownMenuItem>
                            {aiAvailable && !readonly ? (
                                <DropdownMenuSub>
                                    <DropdownMenuSubTrigger className="flex items-center gap-4">
                                        AI 助手
                                        <Sparkles className="ml-auto size-3.5" />
                                    </DropdownMenuSubTrigger>
                                    <DropdownMenuSubContent className="min-w-32">
                                        <DropdownMenuItem
                                            onClick={() =>
                                                askAiCreateTable(group)
                                            }
                                        >
                                            在本组用 AI 建表
                                        </DropdownMenuItem>
                                        {groupTableIds.length
                                            ? aiTableActions(
                                                  groupTarget(group)
                                              ).map((action) => (
                                                  <DropdownMenuItem
                                                      key={action.id}
                                                      onClick={action.run}
                                                  >
                                                      {action.label}
                                                  </DropdownMenuItem>
                                              ))
                                            : null}
                                    </DropdownMenuSubContent>
                                </DropdownMenuSub>
                            ) : null}
                            {!readonly ? (
                                <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        onClick={async () => {
                                            const name = await requestGroupName(
                                                text.renameGroupTitle,
                                                group
                                            );
                                            if (name) renameGroup(group, name);
                                        }}
                                    >
                                        {text.renameGroup}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onClick={editComment}>
                                        {text.editComment}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        className="!text-red-700"
                                        onClick={() => dissolveGroup(group)}
                                    >
                                        {text.dissolveGroup}
                                    </DropdownMenuItem>
                                </>
                            ) : null}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            ) : null}
        </div>
    );
};
