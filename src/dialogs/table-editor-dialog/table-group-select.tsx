import React, { useState } from 'react';
import { FolderPlus } from 'lucide-react';
import { Input } from '@/components/input/input';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
} from '@/components/select/select';
import type { DBTable } from '@/lib/domain/db-table';
import {
    UNGROUPED,
    useGroupText,
    useTableGroups,
} from '@/pages/editor-page/side-panel/tables-section/table-groups/use-table-groups';

const NEW_GROUP = '__new_group__';

export interface TableGroupSelectProps {
    table: DBTable;
    readonly: boolean;
}

export const TableGroupSelect: React.FC<TableGroupSelectProps> = ({
    table,
    readonly,
}) => {
    const text = useGroupText();
    const { groups, moveTablesToGroup, groupComment } = useTableGroups();
    const [creating, setCreating] = useState(false);
    const [draft, setDraft] = useState('');

    const finishCreate = (save: boolean) => {
        const name = draft.trim();
        setCreating(false);
        setDraft('');
        if (save && name) moveTablesToGroup([table.id], name);
    };

    if (creating) {
        return (
            <Input
                autoFocus
                className="h-8 text-sm text-foreground"
                placeholder={text.groupName}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => finishCreate(true)}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') finishCreate(true);
                    if (e.key === 'Escape') finishCreate(false);
                }}
                data-testid="table-group-input"
                data-local-escape
            />
        );
    }

    return (
        <Select
            value={table.group ?? UNGROUPED}
            disabled={readonly}
            onValueChange={(value) => {
                if (value === NEW_GROUP) {
                    setCreating(true);
                    return;
                }
                moveTablesToGroup(
                    [table.id],
                    value === UNGROUPED ? null : value
                );
            }}
        >
            <SelectTrigger
                className="h-8 text-sm text-foreground [&>span]:min-w-0 [&>span]:truncate"
                data-testid="table-group-select"
            >
                <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-w-[360px]">
                <SelectItem value={UNGROUPED}>
                    <span className="text-muted-foreground">
                        {text.ungrouped}
                    </span>
                </SelectItem>
                {groups.map((group) => {
                    const comment = groupComment(group);
                    return (
                        <SelectItem
                            key={group}
                            value={group}
                            title={comment || undefined}
                        >
                            <span className="flex min-w-0 items-baseline gap-2">
                                <span className="shrink-0">{group}</span>
                                {comment ? (
                                    <span className="max-w-[240px] truncate text-xs text-muted-foreground">
                                        {comment}
                                    </span>
                                ) : null}
                            </span>
                        </SelectItem>
                    );
                })}
                {!readonly ? (
                    <>
                        <SelectSeparator />
                        <SelectItem value={NEW_GROUP}>
                            <span className="flex items-center gap-1.5">
                                <FolderPlus className="size-3.5" />
                                {text.newGroupInline}
                            </span>
                        </SelectItem>
                    </>
                ) : null}
            </SelectContent>
        </Select>
    );
};
