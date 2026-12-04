import React from 'react';
import { Panel } from '@xyflow/react';
import { Network } from 'lucide-react';
import { Button } from '@/components/button/button';
import { Badge } from '@/components/badge/badge';
import { ER_VIEW_KIND_LABEL, useActiveErView } from './er-view-store';
import { useErViewActions } from './use-er-view-actions';
import { ErViewDialog } from './er-view-dialog';

export const ErViewBanner: React.FC = () => {
    const view = useActiveErView();
    const { exitView, editView } = useErViewActions();

    return (
        <>
            <ErViewDialog />
            {view ? (
                <Panel position="top-center">
                    <div
                        className="flex items-center gap-2 rounded-lg border bg-background/95 px-3 py-1.5 shadow-sm"
                        data-testid="er-view-banner"
                    >
                        <Network className="size-4 text-primary" />
                        <Badge
                            variant={
                                view.kind === 'logical'
                                    ? 'default'
                                    : 'secondary'
                            }
                        >
                            {ER_VIEW_KIND_LABEL[view.kind]}
                        </Badge>
                        <span className="max-w-60 truncate text-sm font-semibold">
                            {view.name}
                        </span>
                        <span className="text-xs text-muted-foreground">
                            {view.tableIds.length} 张表
                        </span>
                        <Button
                            variant="ghost"
                            size="sm"
                            className="h-6 px-2 text-xs"
                            onClick={() => editView(view)}
                        >
                            编辑
                        </Button>
                        <Button
                            variant="outline"
                            size="sm"
                            className="h-6 px-2 text-xs"
                            onClick={exitView}
                        >
                            退出视图
                        </Button>
                    </div>
                </Panel>
            ) : null}
        </>
    );
};
