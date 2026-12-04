import React from 'react';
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
    DropdownMenuTrigger,
} from '@/components/dropdown-menu/dropdown-menu';
import { ListItemHeaderButton } from '@/pages/editor-page/side-panel/list-item-header-button/list-item-header-button';
import { cn } from '@/lib/utils';
import {
    groupDroppableId,
    requestGroupName,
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
    const { renameGroup, dissolveGroup, readonly } = useTableGroups();
    const { setNodeRef, isOver } = useDroppable({
        id: groupDroppableId(group),
    });

    return (
        <div
            ref={setNodeRef}
            className={cn(
                'group flex h-8 cursor-pointer select-none items-center gap-1 rounded-md px-1 text-sm font-semibold hover:bg-accent',
                isOver && 'bg-accent ring-1 ring-primary'
            )}
            onClick={onToggle}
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
                    'min-w-0 flex-1 truncate',
                    group === null && 'font-normal text-muted-foreground'
                )}
            >
                {group ?? text.ungrouped}
            </span>
            <span className="text-xs font-normal text-muted-foreground">
                {count}
            </span>
            {group !== null && !readonly ? (
                <div onClick={(e) => e.stopPropagation()}>
                    <DropdownMenu>
                        <DropdownMenuTrigger>
                            <ListItemHeaderButton>
                                <EllipsisVertical />
                            </ListItemHeaderButton>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent className="min-w-40">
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
                            <DropdownMenuItem
                                className="!text-red-700"
                                onClick={() => dissolveGroup(group)}
                            >
                                {text.dissolveGroup}
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            ) : null}
        </div>
    );
};
