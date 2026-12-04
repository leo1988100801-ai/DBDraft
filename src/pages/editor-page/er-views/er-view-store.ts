import { useSyncExternalStore } from 'react';
import { useChartDB } from '@/hooks/use-chartdb';

export type ErViewKind = 'logical' | 'physical';

export interface ErView {
    id: string;
    name: string;
    kind: ErViewKind;
    tableIds: string[];
    createdAt: number;
}

export type ErViewDraft = Pick<ErView, 'name' | 'kind' | 'tableIds'>;

interface ActiveView {
    diagramId: string;
    viewId: string;
}

interface EditRequest {
    title: string;
    initial: ErViewDraft;
    resolve: (value: ErViewDraft | null) => void;
}

export const ER_VIEW_KIND_LABEL: Record<ErViewKind, string> = {
    logical: '逻辑视图',
    physical: '物理视图',
};

const storageKey = (diagramId: string) => `dbdraft-er-views-${diagramId}`;
const EMPTY: ErView[] = [];
const cache = new Map<string, ErView[]>();
const listeners = new Set<() => void>();
let active: ActiveView | null = null;
let editRequest: EditRequest | null = null;

const emit = () => listeners.forEach((listener) => listener());

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

const sanitize = (value: unknown): ErView[] => {
    if (!Array.isArray(value)) return EMPTY;
    return value
        .filter(
            (v): v is ErView =>
                !!v &&
                typeof v.id === 'string' &&
                typeof v.name === 'string' &&
                (v.kind === 'logical' || v.kind === 'physical') &&
                Array.isArray(v.tableIds)
        )
        .map((v) => ({
            id: v.id,
            name: v.name,
            kind: v.kind,
            tableIds: v.tableIds.filter(
                (id: unknown): id is string => typeof id === 'string'
            ),
            createdAt: typeof v.createdAt === 'number' ? v.createdAt : 0,
        }));
};

export const subscribeErViews = subscribe;

export const getErViews = (diagramId: string): ErView[] => {
    const cached = cache.get(diagramId);
    if (cached) return cached;
    let views = EMPTY;
    try {
        const raw = localStorage.getItem(storageKey(diagramId));
        if (raw) views = sanitize(JSON.parse(raw));
    } catch {
        views = EMPTY;
    }
    cache.set(diagramId, views);
    return views;
};

export const setErViews = (diagramId: string, views: unknown) => {
    const next = sanitize(views);
    cache.set(diagramId, next);
    try {
        localStorage.setItem(storageKey(diagramId), JSON.stringify(next));
    } catch {
        // Storage full or unavailable: keep the in-memory copy.
    }
    if (
        active?.diagramId === diagramId &&
        !next.some((v) => v.id === active?.viewId)
    ) {
        active = null;
    }
    emit();
};

export const getActiveErViewId = (diagramId: string) =>
    active?.diagramId === diagramId ? active.viewId : null;

export const setActiveErView = (diagramId: string, viewId: string | null) => {
    active = viewId ? { diagramId, viewId } : null;
    emit();
};

export const requestErViewEdit = (title: string, initial: ErViewDraft) =>
    new Promise<ErViewDraft | null>((resolve) => {
        editRequest?.resolve(null);
        editRequest = { title, initial, resolve };
        emit();
    });

export const useErViewEditRequest = () => {
    const request = useSyncExternalStore(subscribe, () => editRequest);
    const close = (value: ErViewDraft | null) => {
        const current = editRequest;
        editRequest = null;
        emit();
        current?.resolve(value);
    };
    return { request, close };
};

export const useErViewList = () => {
    const { currentDiagram } = useChartDB();
    const diagramId = currentDiagram.id;
    const views = useSyncExternalStore(subscribe, () => getErViews(diagramId));
    return { diagramId, views };
};

export const useActiveErView = (): ErView | null => {
    const { diagramId, views } = useErViewList();
    const current = useSyncExternalStore(subscribe, () => active);
    if (!current || current.diagramId !== diagramId) return null;
    return views.find((v) => v.id === current.viewId) ?? null;
};

/** Canvas shows comment names and hides column types in logical views. */
export const useIsLogicalView = () => useActiveErView()?.kind === 'logical';
