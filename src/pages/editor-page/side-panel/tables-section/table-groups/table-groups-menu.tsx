import React from 'react';
import { FolderTree } from 'lucide-react';
import { Button } from '@/components/button/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/dropdown-menu/dropdown-menu';
import { useAlert } from '@/context/alert-context/alert-context';
import {
    requestGroupName,
    useGroupText,
    useTableGroups,
} from './use-table-groups';

export const TableGroupsMenu: React.FC = () => {
    const text = useGroupText();
    const { showAlert } = useAlert();
    const { groups, addGroup, dissolveAll, previewAutoGroup, applyAutoGroup } =
        useTableGroups();

    const autoGroup = () => {
        const { assignment, groups: newGroups } = previewAutoGroup();
        showAlert({
            title: text.autoGroupTitle,
            description: text.autoGroupDescription(assignment.size, newGroups),
            actionLabel: assignment.size ? text.apply : undefined,
            closeLabel: text.cancel,
            onAction: assignment.size
                ? () => applyAutoGroup(assignment)
                : undefined,
        });
    };

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    variant="secondary"
                    className="h-8 p-2"
                    title={text.groups}
                >
                    <FolderTree className="size-4" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
                <DropdownMenuItem
                    onClick={async () => {
                        const name = await requestGroupName(text.newGroupTitle);
                        if (name) addGroup(name);
                    }}
                >
                    {text.newGroup}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={autoGroup}>
                    {text.autoGroup}
                </DropdownMenuItem>
                {groups.length ? (
                    <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                            className="!text-red-700"
                            onClick={dissolveAll}
                        >
                            {text.dissolveAll}
                        </DropdownMenuItem>
                    </>
                ) : null}
            </DropdownMenuContent>
        </DropdownMenu>
    );
};
