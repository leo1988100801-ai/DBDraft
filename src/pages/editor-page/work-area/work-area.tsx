import React, { useEffect } from 'react';
import { cn } from '@/lib/utils';
import {
    DIAGRAM_TAB,
    switchTabsProject,
    useQueryTabs,
} from '@/lib/desktop/query/query-tabs-store';
import { WorkAreaTabs } from './work-area-tabs';
import { QueryTabView } from './query-tab/query-tab';
import { TableDataTab } from './table-tab/table-data-tab';
import { PendingTransactions } from './pending-transactions';

export interface WorkAreaProps {
    projectId: string;
    /** 关系图。切到其他标签时只隐藏不卸载，视图位置和选中状态都保留。 */
    diagram: React.ReactNode;
}

export const WorkArea: React.FC<WorkAreaProps> = ({ projectId, diagram }) => {
    const { tabs, activeId, projectId: loadedId } = useQueryTabs();

    useEffect(() => {
        switchTabsProject(projectId);
        return () => switchTabsProject(null);
    }, [projectId]);

    const ready = loadedId === projectId;
    const active = ready ? activeId : DIAGRAM_TAB;

    return (
        <div className="flex h-full min-h-0 flex-col">
            <WorkAreaTabs tabs={ready ? tabs : []} activeId={active} />
            <div className="relative min-h-0 flex-1">
                <div
                    className={cn(
                        'absolute inset-0',
                        active !== DIAGRAM_TAB && 'hidden'
                    )}
                >
                    {diagram}
                </div>
                {ready
                    ? tabs.map((tab) => (
                          <div
                              key={tab.id}
                              role="tabpanel"
                              className={cn(
                                  'absolute inset-0 bg-background',
                                  active !== tab.id && 'hidden'
                              )}
                          >
                              {tab.kind === 'table' ? (
                                  <TableDataTab tab={tab} />
                              ) : (
                                  <QueryTabView tab={tab} />
                              )}
                          </div>
                      ))
                    : null}
            </div>
            <PendingTransactions />
        </div>
    );
};
