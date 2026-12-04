import React, { useMemo } from 'react';
import { useDroppable } from '@dnd-kit/core';
import {
    ChevronDown,
    ChevronRight,
    EllipsisVertical,
    Folder,
    FolderOpen,
} from 'lucide-react';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/dropdown-menu/dropdown-menu';
import { ListItemHeaderButton } from '@/pages/editor-page/side-panel/list-item-header-button/list-item-header-button';
import { useChartDB } from '@/hooks/use-chartdb';
import { useDiagramFilter } from '@/context/diagram-filter-context/use-diagram-filter';
import { cn } from '@/lib/utils';
import {
    groupDroppableId,
    requestGroupName,
    setGroupView,
    useGroupText,
    useTableGroups,
} from './use-table-groups';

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
    const { resetFilter, setTableIdsFilterEmpty, addTablesToFilter } =
        useDiagramFilter();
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
        if (group === null || groupTableIds.length === 0) return;
        resetFilter();
        setTableIdsFilterEmpty();
        addTablesToFilter({ tableIds: groupTableIds });
        setGroupView(group);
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
                            <DropdownMenuItem
                                disabled={groupTableIds.length === 0}
                                onClick={showGroupEr}
                            >
                                {text.viewGroupEr}
                            </DropdownMenuItem>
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
