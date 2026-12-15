import React, {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { cn } from '@/lib/utils';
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

type Row =
    | {
          kind: 'header';
          key: string;
          group: string | null;
          count: number;
          collapsed: boolean;
      }
    | { kind: 'table'; key: string; table: DBTable; indent: boolean }
    | { kind: 'footer'; key: string; group: string };

const ROW_HEIGHT: Record<Row['kind'], number> = {
    header: 36,
    table: 49,
    footer: 40,
};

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
    const listRef = useRef<HTMLDivElement>(null);
    const [scrollMargin, setScrollMargin] = useState(0);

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

    const rows = useMemo<Row[]>(() => {
        if (!sections) {
            return displayOrder.map((table) => ({
                kind: 'table',
                key: table.id,
                table,
                indent: false,
            }));
        }
        const list: Row[] = [];
        for (const section of sections) {
            const key = section.group ?? '';
            const collapsed = !filtering && isCollapsed(key);
            list.push({
                kind: 'header',
                key: `group-${key}`,
                group: section.group,
                count: section.tables.length,
                collapsed,
            });
            if (collapsed) continue;
            for (const table of section.tables) {
                list.push({
                    kind: 'table',
                    key: table.id,
                    table,
                    indent: true,
                });
            }
            if (section.group !== null) {
                list.push({
                    kind: 'footer',
                    key: `footer-${key}`,
                    group: section.group,
                });
            }
        }
        return list;
    }, [sections, displayOrder, filtering, isCollapsed]);

    // The list lives inside the side panel's ScrollArea; only rows near the viewport are mounted.
    const scrollElement = useCallback(
        () =>
            listRef.current?.closest<HTMLElement>(
                '[data-radix-scroll-area-viewport]'
            ) ?? null,
        []
    );

    useLayoutEffect(() => {
        const list = listRef.current;
        const viewport = scrollElement();
        if (!list || !viewport) return;
        setScrollMargin(
            list.getBoundingClientRect().top -
                viewport.getBoundingClientRect().top +
                viewport.scrollTop
        );
    }, [scrollElement, rows.length]);

    const virtualizer = useVirtualizer({
        count: rows.length,
        getScrollElement: scrollElement,
        // Collapsed row heights; rows above the target are never measured when jumping to it.
        estimateSize: (index) => ROW_HEIGHT[rows[index]?.kind ?? 'table'],
        getItemKey: (index) => rows[index].key,
        overscan: 10,
        scrollMargin,
    });

    useEffect(() => {
        if (
            !openedTableInSidebar ||
            lastOpenedTable.current === openedTableInSidebar
        ) {
            return;
        }
        lastOpenedTable.current = openedTableInSidebar;
        const index = rows.findIndex(
            (row) =>
                row.kind === 'table' && row.table.id === openedTableInSidebar
        );
        if (index < 0) return;
        virtualizer.scrollToIndex(index, { align: 'start' });
        // Align again once the previously opened table has collapsed and the rows are measured.
        let frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(() =>
                virtualizer.scrollToIndex(index, { align: 'start' })
            );
        });
        return () => cancelAnimationFrame(frame);
    }, [openedTableInSidebar, rows, virtualizer]);

    const renderRow = (row: Row) => {
        if (row.kind === 'header') {
            const key = row.group ?? '';
            return (
                <GroupHeader
                    group={row.group}
                    count={row.count}
                    collapsed={row.collapsed}
                    onToggle={() => toggleCollapsed(key)}
                />
            );
        }
        if (row.kind === 'footer') return <GroupFooter group={row.group} />;
        return <TableListItem table={row.table} />;
    };

    return (
        <Accordion
            type="single"
            collapsible
            className="w-full"
            value={openedTableInSidebar}
            onValueChange={openTableFromSidebar}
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
                    <div
                        ref={listRef}
                        className="relative w-full"
                        style={{ height: virtualizer.getTotalSize() }}
                    >
                        {virtualizer.getVirtualItems().map((item) => {
                            const row = rows[item.index];
                            return (
                                <div
                                    key={item.key}
                                    data-index={item.index}
                                    ref={virtualizer.measureElement}
                                    className={cn(
                                        'absolute left-0 top-0 w-full pb-1',
                                        row.kind !== 'header' &&
                                            (row.kind === 'footer' ||
                                                row.indent) &&
                                            'pl-3'
                                    )}
                                    style={{
                                        transform: `translateY(${item.start - scrollMargin}px)`,
                                    }}
                                >
                                    {renderRow(row)}
                                </div>
                            );
                        })}
                    </div>
                </SortableContext>
            </DndContext>
        </Accordion>
    );
};
