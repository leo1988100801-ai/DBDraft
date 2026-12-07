import { useSyncExternalStore } from 'react';

export const QUICK_ACTIONS = [
    { label: '建表', text: '帮我设计一张新表：' },
    { label: '补全备注', text: '为缺少中文备注的表和字段补全备注' },
    {
        label: '检查规范',
        text: '按当前数据库的设计规范检查现有表结构，列出问题并给出修改提案',
    },
    { label: '解释结构', text: '解释一下当前这些表之间的关系和用途' },
];

const STORAGE_KEY = 'dbdraft-ai-panel-open';
const listeners = new Set<() => void>();
let open = (() => {
    try {
        return localStorage.getItem(STORAGE_KEY) === 'true';
    } catch {
        return false;
    }
})();

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

export const setAiPanelOpen = (next: boolean) => {
    open = next;
    try {
        localStorage.setItem(STORAGE_KEY, String(next));
    } catch {
        // Storage unavailable: keep the in-memory state.
    }
    listeners.forEach((listener) => listener());
};

export const toggleAiPanel = () => setAiPanelOpen(!open);

export interface AiRequest {
    text: string;
    /** Send right away; otherwise only fill the composer for the user to finish. */
    send: boolean;
    files?: { name: string; text: string }[];
}

let pendingRequest: AiRequest | null = null;

/** Opens the panel and hands a prompt to the composer. */
export const askAi = (request: AiRequest) => {
    pendingRequest = request;
    setAiPanelOpen(true);
};

export const takeAiRequest = () => {
    const request = pendingRequest;
    pendingRequest = null;
    return request;
};

export const usePendingAiRequest = () =>
    useSyncExternalStore(subscribe, () => pendingRequest);

export const useAiPanelOpen = () => useSyncExternalStore(subscribe, () => open);
