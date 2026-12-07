import { useSyncExternalStore } from 'react';

/** undefined group: all groups selected */
let request: { group: string | null | undefined } | undefined;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

/** Opens the dialog; pass a group to preselect only that group. */
export const openDataDictionaryDialog = (group?: string | null) => {
    request = { group };
    emit();
};

export const closeDataDictionaryDialog = () => {
    request = undefined;
    emit();
};

export const useDataDictionaryRequest = () =>
    useSyncExternalStore(subscribe, () => request);
