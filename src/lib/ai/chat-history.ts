import { useEffect, useState } from 'react';
import type { AiChatSummary } from './ai-bridge';
import { aiBridge } from './ai-settings-store';
import {
    getChat,
    hasChat,
    listChats,
    loadChat,
    subscribeChats,
    type ChatItem,
    type ChatState,
} from './ai-chat-store';

const SAVE_DELAY_MS = 800;

interface ChatRecord {
    id: string;
    title: string;
    createdAt: number;
    updatedAt: number;
    dshSessionId?: string;
    items: ChatItem[];
    proposals: ChatState['proposals'];
    proposalCount: number;
    consolidatedUpTo?: number;
    sentMemory?: string;
}

const saved = new Map<string, ChatState>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const listListeners = new Set<() => void>();
let listVersion = 0;

const bumpList = () => {
    listVersion++;
    listListeners.forEach((listener) => listener());
};

/** 查询结果的行只显示在当时的卡片里，不写进对话记录。 */
export const withoutResultRows = (item: ChatItem): ChatItem => {
    if (item.kind !== 'sql-card') return item;
    const hadRows =
        !!item.result?.rows?.length ||
        !!item.writeResults?.some((r) => r.rows?.length);
    if (!hadRows) return item;
    return {
        ...item,
        result: item.result ? { ...item.result, rows: undefined } : undefined,
        writeResults: item.writeResults?.map((r) => ({
            ...r,
            rows: undefined,
        })),
        rowsDropped: true,
    };
};

const toRecord = (chat: ChatState): ChatRecord => ({
    id: chat.chatId!,
    title: chat.title ?? '未命名对话',
    createdAt: chat.createdAt ?? Date.now(),
    updatedAt: Date.now(),
    dshSessionId: chat.dshSessionId,
    items: chat.items.map(withoutResultRows),
    proposals: chat.proposals,
    proposalCount: chat.proposalCount,
    consolidatedUpTo: chat.consolidatedUpTo,
    sentMemory: chat.sentMemory,
});

/** Cards still waiting for the user can't be answered after a restart. */
const settle = (item: ChatItem): ChatItem => {
    if (
        item.kind === 'delegation' &&
        (item.status === 'confirm' || item.status === 'running')
    ) {
        return { ...item, status: 'cancelled' };
    }
    if (
        item.kind === 'skill-install' &&
        (item.status === 'confirm' || item.status === 'installing')
    ) {
        return { ...item, status: 'failed', error: '对话已中断，没有安装' };
    }
    if (
        item.kind === 'plugin-install' &&
        ['checking', 'confirm', 'installing'].includes(item.status)
    ) {
        return {
            ...item,
            status: 'failed',
            token: undefined,
            error: '对话已中断，没有安装',
        };
    }
    if (item.kind === 'sql-card' && item.status === 'running') {
        return { ...item, status: 'failed', error: '对话已中断，结果不确定' };
    }
    if (
        item.kind === 'sql-card' &&
        item.mode === 'read' &&
        item.status === 'confirm'
    ) {
        return { ...item, status: 'cancelled' };
    }
    if (item.kind === 'tool' && item.result === undefined) {
        return { ...item, result: '对话已中断，没有结果', isError: true };
    }
    return item;
};

const fromRecord = (record: ChatRecord): ChatState => ({
    chatId: record.id,
    title: record.title,
    createdAt: record.createdAt,
    dshSessionId: record.dshSessionId,
    items: record.items.map(settle),
    proposals: record.proposals ?? {},
    proposalCount: record.proposalCount ?? 0,
    consolidatedUpTo: record.consolidatedUpTo,
    sentMemory: record.sentMemory,
    status: 'idle',
});

const changed = (a: ChatState | undefined, b: ChatState) =>
    !a ||
    a.chatId !== b.chatId ||
    a.items !== b.items ||
    a.proposals !== b.proposals ||
    a.dshSessionId !== b.dshSessionId ||
    a.consolidatedUpTo !== b.consolidatedUpTo ||
    a.sentMemory !== b.sentMemory;

/** Writes a conversation to this computer's history right away. */
export const saveChatNow = async (key: string, chat = getChat(key)) => {
    clearTimeout(timers.get(key));
    timers.delete(key);
    if (!chat.chatId || !aiBridge?.chats) return;
    if (getChat(key) === chat) saved.set(key, chat);
    try {
        await aiBridge.chats.save(key, toRecord(chat));
        bumpList();
    } catch (error) {
        console.warn('保存对话记录失败', error);
    }
};

let started = false;

/** Saves every conversation shortly after it changes. */
export const startChatPersistence = () => {
    if (started || !aiBridge?.chats) return;
    started = true;
    subscribeChats(() => {
        for (const [key, chat] of listChats()) {
            if (!chat.chatId || !changed(saved.get(key), chat)) continue;
            clearTimeout(timers.get(key));
            timers.set(
                key,
                setTimeout(() => void saveChatNow(key), SAVE_DELAY_MS)
            );
        }
    });
    window.addEventListener('beforeunload', () => {
        for (const key of timers.keys()) void saveChatNow(key);
    });
};

/** Opens a saved conversation as the project's current one. */
export const openSavedChat = async (key: string, chatId: string) => {
    const record = (await aiBridge?.chats?.read(key, chatId)) as
        | ChatRecord
        | undefined;
    if (!record || !Array.isArray(record.items)) {
        throw new Error('对话记录已损坏');
    }
    const chat = fromRecord(record);
    loadChat(key, chat);
    saved.set(key, getChat(key));
    await aiBridge?.reset(key);
};

/** Shows the latest conversation again when a project is reopened. */
export const restoreLatestChat = async (key: string) => {
    if (!key || hasChat(key) || !aiBridge?.chats) return;
    const list = await aiBridge.chats.list(key);
    if (!list.length || hasChat(key)) return;
    await openSavedChat(key, list[0].id);
};

export const deleteSavedChat = async (key: string, chatId: string) => {
    await aiBridge?.chats?.remove(key, chatId);
    bumpList();
};

/** The project's saved conversations, newest first; refreshes on save. */
export const useSavedChats = (key: string, enabled: boolean) => {
    const [list, setList] = useState<AiChatSummary[]>([]);
    const [version, setVersion] = useState(listVersion);
    useEffect(() => {
        const listener = () => setVersion(listVersion);
        listListeners.add(listener);
        return () => {
            listListeners.delete(listener);
        };
    }, []);
    useEffect(() => {
        if (!enabled || !key || !aiBridge?.chats) return;
        let cancelled = false;
        aiBridge.chats
            .list(key)
            .then((next) => {
                if (!cancelled) setList(next);
            })
            .catch(() => {
                if (!cancelled) setList([]);
            });
        return () => {
            cancelled = true;
        };
    }, [key, enabled, version]);
    return list;
};
