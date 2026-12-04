import { useCallback } from 'react';
import { useChartDB } from '@/hooks/use-chartdb';
import { useDiagramFilter } from '@/context/diagram-filter-context/use-diagram-filter';
import { generateId } from '@/lib/utils';
import { setGroupView } from '../side-panel/tables-section/table-groups/use-table-groups';
import {
    ER_VIEW_KIND_LABEL,
    getActiveErViewId,
    getErViews,
    requestErViewEdit,
    setActiveErView,
    setErViews,
    type ErView,
    type ErViewKind,
} from './er-view-store';

export const useErViewActions = () => {
    const { currentDiagram, tables } = useChartDB();
    const diagramId = currentDiagram.id;
    const { resetFilter, setTableIdsFilterEmpty, addTablesToFilter } =
        useDiagramFilter();

    const showOnly = useCallback(
        (tableIds: string[]) => {
            resetFilter();
            setTableIdsFilterEmpty();
            addTablesToFilter({ tableIds });
        },
        [resetFilter, setTableIdsFilterEmpty, addTablesToFilter]
    );

    const openView = useCallback(
        (view: ErView) => {
            const existing = new Set(tables.map((t) => t.id));
            showOnly(view.tableIds.filter((id) => existing.has(id)));
            setGroupView(null);
            setActiveErView(diagramId, view.id);
        },
        [tables, showOnly, diagramId]
    );

    const exitView = useCallback(() => {
        setActiveErView(diagramId, null);
        setGroupView(null);
        resetFilter();
    }, [diagramId, resetFilter]);

    const showGroupEr = useCallback(
        (group: string) => {
            const ids = tables
                .filter((t) => t.group === group)
                .map((t) => t.id);
            if (ids.length === 0) return;
            setActiveErView(diagramId, null);
            showOnly(ids);
            setGroupView(group);
        },
        [tables, showOnly, diagramId]
    );

    /** Opens the view dialog; saves and opens the new view when confirmed. */
    const createView = useCallback(
        async (
            kind: ErViewKind,
            preset?: { name?: string; tableIds?: string[] }
        ) => {
            const draft = await requestErViewEdit(
                `新建${ER_VIEW_KIND_LABEL[kind]}`,
                {
                    name: preset?.name ?? '',
                    kind,
                    tableIds: preset?.tableIds ?? [],
                }
            );
            if (!draft) return;
            const view: ErView = {
                id: generateId(),
                createdAt: Date.now(),
                ...draft,
            };
            setErViews(diagramId, [...getErViews(diagramId), view]);
            openView(view);
        },
        [diagramId, openView]
    );

    const editView = useCallback(
        async (view: ErView) => {
            const draft = await requestErViewEdit('编辑视图', {
                name: view.name,
                kind: view.kind,
                tableIds: view.tableIds,
            });
            if (!draft) return;
            const updated: ErView = { ...view, ...draft };
            setErViews(
                diagramId,
                getErViews(diagramId).map((v) =>
                    v.id === view.id ? updated : v
                )
            );
            openView(updated);
        },
        [diagramId, openView]
    );

    const deleteView = useCallback(
        (view: ErView) => {
            if (getActiveErViewId(diagramId) === view.id) exitView();
            setErViews(
                diagramId,
                getErViews(diagramId).filter((v) => v.id !== view.id)
            );
        },
        [diagramId, exitView]
    );

    return {
        openView,
        exitView,
        showGroupEr,
        createView,
        editView,
        deleteView,
    };
};
