import { useCallback } from 'react';
import { useStoreApi } from '@xyflow/react';

type StoreApi = ReturnType<typeof useStoreApi>;
type Updates = Parameters<
    ReturnType<StoreApi['getState']>['updateNodeInternals']
>[0];

const nodeElements = new WeakMap<StoreApi, Map<string, HTMLDivElement>>();

const nodeElementsOf = (store: StoreApi) => {
    let map = nodeElements.get(store);
    if (!map) {
        map = new Map();
        store
            .getState()
            .domNode?.querySelectorAll<HTMLDivElement>('.react-flow__node')
            .forEach((el) => {
                if (el.dataset.id) map!.set(el.dataset.id, el);
            });
        nodeElements.set(store, map);
        requestAnimationFrame(() => nodeElements.delete(store));
    }
    return map;
};

/**
 * Same as React Flow's `useUpdateNodeInternals`, but node elements are looked up in a map built
 * once per frame. The stock hook runs one `querySelector` over the whole canvas per call, which is
 * quadratic when thousands of table nodes and their fields mount together.
 */
export const useCachedUpdateNodeInternals = () => {
    const store = useStoreApi();
    return useCallback(
        (id: string | string[]) => {
            const { domNode, updateNodeInternals } = store.getState();
            const elements = nodeElementsOf(store);
            const updates: Updates = new Map();
            for (const one of Array.isArray(id) ? id : [id]) {
                let nodeElement = elements.get(one);
                if (!nodeElement?.isConnected) {
                    nodeElement =
                        domNode?.querySelector<HTMLDivElement>(
                            `.react-flow__node[data-id="${one}"]`
                        ) ?? undefined;
                }
                if (nodeElement) {
                    updates.set(one, { id: one, nodeElement, force: true });
                }
            }
            requestAnimationFrame(() =>
                updateNodeInternals(updates, { triggerFitView: false })
            );
        },
        [store]
    );
};
