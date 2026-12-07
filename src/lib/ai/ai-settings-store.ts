import { useEffect, useSyncExternalStore } from 'react';
import { desktopBridge } from '@/lib/desktop/desktop-bridge';
import type { ProjectAiSettings } from '@/lib/desktop/project/project-file';
import type { AiModelConfig, AiRuntimeStatus, AiSettings } from './ai-bridge';

interface Snapshot {
    settings: AiSettings | null;
    runtime: AiRuntimeStatus | null;
    dialogOpen: boolean;
}

let snapshot: Snapshot = { settings: null, runtime: null, dialogOpen: false };
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;

const set = (patch: Partial<Snapshot>) => {
    snapshot = { ...snapshot, ...patch };
    listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

export const aiBridge = desktopBridge?.ai;
export const isAiSupported = () => !!aiBridge;

export const setAiSettings = (settings: AiSettings) => set({ settings });

export const refreshAiSettings = () => {
    if (!aiBridge) return Promise.resolve();
    loading ??= Promise.all([aiBridge.settings(), aiBridge.runtimeStatus()])
        .then(([settings, runtime]) => set({ settings, runtime }))
        .catch(() => undefined)
        .finally(() => {
            loading = null;
        });
    return loading;
};

export const useAiSettings = () => {
    const state = useSyncExternalStore(subscribe, () => snapshot);
    useEffect(() => {
        if (!state.settings) refreshAiSettings();
    }, [state.settings]);
    return state;
};

export const openAiSettingsDialog = () => {
    set({ dialogOpen: true });
    refreshAiSettings();
};

export const closeAiSettingsDialog = () => set({ dialogOpen: false });

/**
 * The project names a vendor + model; each machine maps it onto its own
 * configured route, falling back to the local default.
 */
export const resolveProjectModel = (
    settings: AiSettings | null,
    ai?: ProjectAiSettings
): AiModelConfig | null => {
    if (!settings || settings.models.length === 0) return null;
    const preferred = ai?.preferredModel;
    const match = preferred
        ? settings.models.find(
              (m) =>
                  m.vendor === preferred.vendor && m.model === preferred.model
          )
        : undefined;
    return (
        match ??
        settings.models.find((m) => m.id === settings.defaultModelId) ??
        settings.models[0]
    );
};
