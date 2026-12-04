import React from 'react';
import { ChevronDown, Network, Plus } from 'lucide-react';
import { Button } from '@/components/button/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/components/dropdown-menu/dropdown-menu';
import { useChartDB } from '@/hooks/use-chartdb';
import { ER_VIEW_KIND_LABEL } from '@/pages/editor-page/er-views/er-view-store';
import { useErViewActions } from '@/pages/editor-page/er-views/use-er-view-actions';

export interface GroupFooterProps {
    group: string;
}

export const GroupFooter: React.FC<GroupFooterProps> = ({ group }) => {
    const { tables, readonly } = useChartDB();
    const { showGroupEr, createView } = useErViewActions();
    const tableIds = tables.filter((t) => t.group === group).map((t) => t.id);
    const empty = tableIds.length === 0;

    return (
        <div className="flex items-center gap-2 py-1" data-group-footer={group}>
            <Button
                variant="outline"
                size="sm"
                className="h-7 flex-1 gap-1 px-2 text-xs"
                disabled={empty}
                onClick={() => showGroupEr(group)}
            >
                <Network className="size-3.5" />
                查看 ER 图
            </Button>
            {!readonly ? (
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            variant="outline"
                            size="sm"
                            className="h-7 flex-1 gap-1 px-2 text-xs"
                            disabled={empty}
                        >
                            <Plus className="size-3.5" />
                            新建视图
                            <ChevronDown className="size-3" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="min-w-32">
                        {(['logical', 'physical'] as const).map((kind) => (
                            <DropdownMenuItem
                                key={kind}
                                onClick={() =>
                                    createView(kind, { name: group, tableIds })
                                }
                            >
                                {ER_VIEW_KIND_LABEL[kind]}
                            </DropdownMenuItem>
                        ))}
                    </DropdownMenuContent>
                </DropdownMenu>
            ) : null}
        </div>
    );
};
