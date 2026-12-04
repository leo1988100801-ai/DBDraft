import React, { useCallback, useMemo } from 'react';
import { Accordion } from '@/components/accordion/accordion';
import { TableListItem } from './table-list-item/table-list-item';
import type { DBTable } from '@/lib/domain/db-table';
import { useLayout } from '@/hooks/use-layout';
import {
    closestCenter,
    DndContext,
    type DragEndEvent,
    PointerSensor,
    useSensor,
    useSensors,
} from '@dnd-kit/core';
import {
    arrayMove,
    SortableContext,
    verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { useChartDB } from '@/hooks/use-chartdb.ts';
import { GroupHeader } from '../table-groups/group-header';
import { GroupFooter } from '../table-groups/group-footer';
import { useActiveErView } from '@/pages/editor-page/er-views/er-view-store';
import {
    groupDroppableId,
    useGroupView,
    useTableGroups,
} from '../table-groups/use-table-groups';

export interface TableListProps {
    tables: DBTable[];
    /** Text filter active: show matching groups expanded, hide empty ones */
    filtering?: boolean;
}

const compareTables = (table1: DBTable, table2: DBTable) => {
    // if one table has order and the other doesn't, the one with order should come first
    if (table1.order && table2.order === undefined) {
        return -1;
    }

    if (table1.order === undefined && table2.order) {
        return 1;
    }

    // if both tables have order, sort by order
    if (table1.order !== undefined && table2.order !== undefined) {
        return (table1.order ?? 0) - (table2.order ?? 0);
    }

    // if both tables don't have order, sort by name
    if (table1.isView === table2.isView) {
        // Both are either tables or views, so sort alphabetically by name
        return table1.name.localeCompare(table2.name);
    }
    // If one is a view and the other is not, put tables first
    return table1.isView ? 1 : -1;
};

export const TableList: React.FC<TableListProps> = ({ tables, filtering }) => {
    const { updateTablesState } = useChartDB();
    const { groups, isCollapsed, toggleCollapsed } = useTableGroups();
    const groupView = useGroupView();
    const activeErView = useActiveErView();
    const hideEmpty = filtering || groupView !== null || activeErView !== null;

    const { openTableFromSidebar, openedTableInSidebar } = useLayout();
    const lastOpenedTable = React.useRef<string | null>(null);
    const refs = useMemo(
        () =>
            tables.reduce(
                (acc, table) => {
                    acc[table.id] = React.createRef();
                    return acc;
                },
                {} as Record<string, React.RefObject<HTMLDivElement>>
            ),
        [tables]
    );

    const scrollToTable = useCallback(
        (id: string) =>
            refs[id]?.current?.scrollIntoView({
                behavior: 'smooth',
                block: 'start',
            }),
        [refs]
    );

    const sensors = useSensors(useSensor(PointerSensor));

    const sortedTables = useMemo(
        () => [...tables].sort(compareTables),
        [tables]
    );

    const sections = useMemo(() => {
        if (groups.length === 0) return null;
        const known = new Set(groups);
        const list = groups.map((group) => ({
            group: group as string | null,
            tables: sortedTables.filter((t) => t.group === group),
        }));
        list.push({
            group: null,
            tables: sortedTables.filter((t) => !t.group || !known.has(t.group)),
        });
        return hideEmpty ? list.filter((s) => s.tables.length > 0) : list;
    }, [groups, sortedTables, hideEmpty]);

    const displayOrder = useMemo(
        () => (sections ? sections.flatMap((s) => s.tables) : sortedTables),
        [sections, sortedTables]
    );

    const handleDragEnd = (event: DragEndEvent) => {
        const { active, over } = event;
        if (!over || !active || active.id === over.id) return;

        const activeTable = displayOrder.find((t) => t.id === active.id);
        if (!activeTable) return;

        const overId = String(over.id);
        const droppedOnGroup = sections?.find(
            (s) => groupDroppableId(s.group) === overId
        );
        const overTable = displayOrder.find((t) => t.id === over.id);

        let targetGroup: string | null | undefined;
        let order = displayOrder;
        if (droppedOnGroup) {
            targetGroup = droppedOnGroup.group;
        } else if (overTable) {
            if (sections) targetGroup = overTable.group ?? null;
            order = arrayMove<DBTable>(
                displayOrder,
                displayOrder.findIndex((t) => t.id === active.id),
                displayOrder.findIndex((t) => t.id === over.id)
            );
        } else {
            return;
        }

        const tablesOrders = order.reduce((acc, table, index) => {
            acc.set(table.id, index);
            return acc;
        }, new Map<string, number>());
        const changeGroup =
            targetGroup !== undefined &&
            (activeTable.group ?? null) !== targetGroup;

        updateTablesState((current: DBTable[]) =>
            current.map((table) => ({
                id: table.id,
                order: tablesOrders.get(table.id) ?? table.order,
                ...(changeGroup && table.id === activeTable.id
                    ? { group: targetGroup }
                    : {}),
            }))
        );
    };

    const handleScrollToTable = useCallback(() => {
        if (
            openedTableInSidebar &&
            lastOpenedTable.current !== openedTableInSidebar
        ) {
            lastOpenedTable.current = openedTableInSidebar;
            scrollToTable(openedTableInSidebar);
        }
    }, [scrollToTable, openedTableInSidebar]);

    const renderItems = (items: DBTable[]) =>
        items.map((table) => (
            <TableListItem key={table.id} table={table} ref={refs[table.id]} />
        ));

    return (
        <Accordion
            type="single"
            collapsible
            className="flex w-full flex-col gap-1"
            value={openedTableInSidebar}
            onValueChange={openTableFromSidebar}
            onAnimationEnd={handleScrollToTable}
        >
            <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={handleDragEnd}
            >
                <SortableContext
                    items={displayOrder}
                    strategy={verticalListSortingStrategy}
                >
                    {sections
                        ? sections.map((section) => {
                              const key = section.group ?? '';
                              const collapsed = !filtering && isCollapsed(key);
                              return (
                                  <React.Fragment key={`group-${key}`}>
                                      <GroupHeader
                                          group={section.group}
                                          count={section.tables.length}
                                          collapsed={collapsed}
                                          onToggle={() => toggleCollapsed(key)}
                                      />
                                      {collapsed ? null : (
                                          <div className="flex flex-col gap-1 pl-3">
                                              {renderItems(section.tables)}
                                              {section.group !== null ? (
                                                  <GroupFooter
                                                      group={section.group}
                                                  />
                                              ) : null}
                                          </div>
                                      )}
                                  </React.Fragment>
                              );
                          })
                        : renderItems(displayOrder)}
                </SortableContext>
            </DndContext>
        </Accordion>
    );
};
