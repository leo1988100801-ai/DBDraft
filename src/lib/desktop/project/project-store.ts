import { useSyncExternalStore } from 'react';
import type { Diagram } from '@/lib/domain/diagram';
import { desktopBridge } from '../desktop-bridge';
import {
    serializeProject,
    type ProjectAiSettings,
    type ProjectConnection,
    type ProjectFile,
    type ProjectUiState,
} from './project-file';

export type ProjectSaveStatus = 'saved' | 'dirty' | 'saving' | 'error';

export interface ProjectState {
    path: string;
    project: ProjectFile;
    status: ProjectSaveStatus;
    error?: string;
    lastSavedAt?: string;
}

export interface ProjectSnapshot {
    diagram?: Diagram;
    ui?: ProjectUiState;
}

export const AUTOSAVE_DELAY_MS = 1000;
const SESSION_KEY = 'chartdb-current-project-path';

let state: ProjectState | null = null;
let snapshotSource: (() => ProjectSnapshot) | null = null;
let lastSnapshot: ProjectSnapshot | null = null;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saveChain: Promise<void> = Promise.resolve();
let revision = 0;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((listener) => listener());
const setState = (next: ProjectState | null) => {
    state = next;
    emit();
};

export const subscribeProject = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

export const getProjectState = () => state;

export const useProject = () =>
    useSyncExternalStore(subscribeProject, getProjectState);

export const isProjectMode = () => !!desktopBridge?.projects;

/** Path of the project open in this window, survives a renderer reload. */
export const getSessionProjectPath = () =>
    sessionStorage.getItem(SESSION_KEY) ?? undefined;

export const setCurrentProject = (path: string, project: ProjectFile) => {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    revision = 0;
    snapshotSource = null;
    lastSnapshot = null;
    sessionStorage.setItem(SESSION_KEY, path);
    desktopBridge?.projects?.opened?.(path).catch(() => {});
    setState({
        path,
        project,
        status: 'saved',
        lastSavedAt: project.updatedAt,
    });
};

export const closeCurrentProject = async () => {
    const closing = state?.project.id;
    const closingPath = state?.path;
    await flushProject();
    // Another project may have been opened while the flush was running.
    if (state?.project.id !== closing) return;
    sessionStorage.removeItem(SESSION_KEY);
    snapshotSource = null;
    lastSnapshot = null;
    setState(null);
    if (closingPath) {
        desktopBridge?.projects?.closed?.(closingPath).catch(() => {});
    }
};

/** The editor registers where the live diagram can be read from. */
export const registerProjectSnapshotSource = (
    source: () => ProjectSnapshot
) => {
    snapshotSource = source;
    lastSnapshot = null;
    return () => {
        if (snapshotSource !== source) return;
        // Keep what the editor showed last so a pending save still has it.
        lastSnapshot = source();
        snapshotSource = null;
    };
};

const buildFile = (current: ProjectState): ProjectFile => {
    const snapshot = snapshotSource?.() ?? lastSnapshot ?? {};
    const diagram = snapshot.diagram ?? current.project.diagram;
    return {
        ...current.project,
        name: diagram.name?.trim() || current.project.name,
        updatedAt: new Date().toISOString(),
        ui: snapshot.ui ?? current.project.ui,
        diagram,
    };
};

const writeProject = async (targetPath?: string) => {
    const current = state;
    const bridge = desktopBridge?.projects;
    if (!current || !bridge) return;
    const savingRevision = revision;
    const file = buildFile(current);
    const path = targetPath ?? current.path;
    setState({ ...current, status: 'saving', error: undefined });
    try {
        const result = await bridge.write(path, serializeProject(file));
        if (!state || state.project.id !== current.project.id) return;
        if (targetPath) sessionStorage.setItem(SESSION_KEY, result.path);
        // AI settings or connections may have changed while writing.
        setState({
            ...state,
            path: result.path,
            project: {
                ...state.project,
                name: file.name,
                updatedAt: file.updatedAt,
                ui: file.ui,
                diagram: file.diagram,
            },
            status: revision === savingRevision ? 'saved' : 'dirty',
            error: undefined,
            lastSavedAt: result.savedAt,
        });
    } catch (error) {
        if (!state) return;
        setState({
            ...state,
            status: 'error',
            error: error instanceof Error ? error.message : String(error),
        });
        throw error;
    }
};

const enqueueWrite = (targetPath?: string) => {
    const run = saveChain.then(() => writeProject(targetPath));
    saveChain = run.catch(() => undefined);
    return run;
};

export const saveProjectNow = () => {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    return enqueueWrite();
};

export const markProjectDirty = (delayMs = AUTOSAVE_DELAY_MS) => {
    if (!state) return;
    revision++;
    if (state.status !== 'dirty' && state.status !== 'saving') {
        setState({ ...state, status: 'dirty' });
    }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        saveTimer = undefined;
        enqueueWrite().catch(() => undefined);
    }, delayMs);
};

export const flushProject = async () => {
    if (!state) return;
    if (saveTimer || state.status === 'dirty' || state.status === 'error') {
        await saveProjectNow().catch(() => undefined);
    } else {
        await saveChain;
    }
};

/** Asks for a new location, writes the project there and keeps editing it. */
export const saveProjectAs = async (): Promise<string | null> => {
    const current = state;
    const bridge = desktopBridge?.projects;
    if (!current || !bridge) return null;
    const target = await bridge.chooseNewPath(
        snapshotSource?.().diagram?.name ?? current.project.name
    );
    if (!target) return null;
    clearTimeout(saveTimer);
    saveTimer = undefined;
    await enqueueWrite(target);
    return target;
};

export const updateProjectAi = (
    patch: Partial<ProjectAiSettings>,
    saveDelayMs = 0
) => {
    if (!state) return;
    const ai: ProjectAiSettings = {
        enabled: false,
        ...state.project.ai,
        ...patch,
    };
    setState({ ...state, project: { ...state.project, ai } });
    markProjectDirty(saveDelayMs);
};

export const getProjectAi = () => state?.project.ai;

export const updateProjectConnections = (
    update: (connections: ProjectConnection[]) => ProjectConnection[]
) => {
    if (!state) return;
    setState({
        ...state,
        project: {
            ...state.project,
            connections: update(state.project.connections),
        },
    });
    markProjectDirty(0);
};
