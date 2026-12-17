import { useSyncExternalStore } from 'react';
import { generateId } from '@/lib/utils';
import type {
    AiAgentId,
    AiEvent,
    AiPluginCheck,
    AiPluginTool,
} from './ai-bridge';
import type { AiProposalItem } from './proposal';
import type { AiQueryResult } from '@/lib/desktop/desktop-bridge';
import type { MemoryChange } from './memory-consolidation';

export type ChatItem =
    | {
          kind: 'user';
          id: string;
          text: string;
          images: { name: string; dataUrl: string }[];
          files?: { name: string; size: number }[];
      }
    | { kind: 'assistant'; id: string; text: string; reasoning: string }
    | {
          kind: 'tool';
          id: string;
          callId: string;
          name: string;
          args: string;
          result?: string;
          isError?: boolean;
      }
    | { kind: 'proposal'; id: string; proposalId: string }
    | { kind: 'notice'; id: string; tone: 'error' | 'info'; text: string }
    | {
          kind: 'memory';
          id: string;
          memoryId: string;
          text: string;
          masked: boolean;
          withdrawn?: boolean;
      }
    | {
          kind: 'consolidation';
          id: string;
          /** Set when the card summarizes the previous conversation. */
          previous?: boolean;
          archiveTitle?: string;
          changes: MemoryChange[];
          undone: number[];
      }
    | DelegationItem
    | SkillInstallItem
    | PluginInstallItem
    | SqlCardItem;

export type SqlCardStatus =
    | 'confirm'
    | 'running'
    | 'done'
    | 'failed'
    | 'rejected'
    | 'cancelled';

/** AI 提交的 SQL：read 为 run_query 的只读查询，write 为 propose_sql 的写语句。 */
export interface SqlCardItem {
    kind: 'sql-card';
    id: string;
    mode: 'read' | 'write';
    connectionId: string;
    connectionName: string;
    env: string;
    database?: string;
    sql: string;
    summary: string;
    status: SqlCardStatus;
    /** 按连接设置没等确认就执行了 */
    auto?: boolean;
    result?: AiQueryResult;
    writeResults?: (AiQueryResult & {
        statement: string;
        /** 旧记录没有；rolledBack 为执行过但已回滚，skipped 为没有执行 */
        status?: 'ok' | 'error' | 'skipped' | 'rolledBack';
        affectedRows?: number;
    })[];
    /** 写入执行完的总结，如“已提交”“已全部回滚” */
    writeSummary?: string;
    /** 发给模型的内容 */
    modelText?: string;
    sentData?: boolean;
    /** 对话记录里不保存结果行，重新打开后为 true */
    rowsDropped?: boolean;
    error?: string;
}

export interface PluginInstallItem {
    kind: 'plugin-install';
    id: string;
    name: string;
    title: string;
    description: string;
    databases: string[] | null;
    version: string;
    tools: AiPluginTool[];
    status:
        | 'checking'
        | 'confirm'
        | 'blocked'
        | 'installing'
        | 'installed'
        | 'rejected'
        | 'failed';
    checks?: AiPluginCheck[];
    token?: string;
    error?: string;
}

export interface SkillInstallItem {
    kind: 'skill-install';
    id: string;
    source: string;
    sourceTitle: string;
    official: boolean;
    name: string;
    title: string;
    description: string;
    databases: string[] | null;
    version: string;
    status: 'confirm' | 'installing' | 'installed' | 'rejected' | 'failed';
    content?: string;
    scope?: 'global' | 'project';
    error?: string;
}

export type DelegationStatus =
    | 'confirm'
    | 'running'
    | 'done'
    | 'failed'
    | 'rejected'
    | 'cancelled';

export interface DelegationItem {
    kind: 'delegation';
    id: string;
    agent: AiAgentId;
    summary: string;
    task: string;
    /** Table names sent as material; empty means the whole diagram. */
    tables: string[];
    tableCount: number;
    withRules: boolean;
    needRepo: boolean;
    status: DelegationStatus;
    repoDir?: string;
    progress: string[];
    startedAt?: number;
    durationMs?: number;
    model?: string | null;
    result?: string;
    error?: string;
}

export type ProposalStatus = 'pending' | 'applied' | 'discarded';

/** Table shape right after a proposal was applied, to spot later edits. */
export interface AppliedTableSnapshot {
    name: string;
    fields: { name: string; type: string }[];
}

export interface ChatProposal {
    id: string;
    number: number;
    summary: string;
    items: AiProposalItem[];
    status: ProposalStatus;
    selected: Record<string, boolean>;
    appliedItemIds: string[];
    appliedTables?: AppliedTableSnapshot[];
    createdAt: number;
}

export type ChatStatus = 'idle' | 'starting' | 'running';

export interface ChatState {
    /** Assigned with the first message; names the saved history entry. */
    chatId?: string;
    title?: string;
    createdAt?: number;
    /** Harness session behind this conversation, to resume after restarts. */
    dshSessionId?: string;
    items: ChatItem[];
    proposals: Record<string, ChatProposal>;
    status: ChatStatus;
    runId?: string;
    proposalCount: number;
    /** Project rules and memory as last sent in this conversation. */
    sentMemory?: string;
    /** Items before this index are already consolidated into memory. */
    consolidatedUpTo?: number;
    consolidating?: boolean;
}

const EMPTY: ChatState = {
    items: [],
    proposals: {},
    status: 'idle',
    proposalCount: 0,
};

const chats = new Map<string, ChatState>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

export const getChat = (key: string): ChatState => chats.get(key) ?? EMPTY;

export const hasChat = (key: string) => chats.has(key);

/** Listens to every change; used to save conversations to disk. */
export const subscribeChats = (listener: () => void) => subscribe(listener);

export const listChats = () => [...chats.entries()];

/** Replaces the current conversation with one restored from history. */
export const loadChat = (key: string, chat: ChatState) => {
    chats.set(key, { ...chat, status: 'idle', runId: undefined });
    emit();
};

const update = (key: string, fn: (chat: ChatState) => ChatState) => {
    chats.set(key, fn(getChat(key)));
    emit();
};

const push = (key: string, item: ChatItem) =>
    update(key, (chat) => ({ ...chat, items: [...chat.items, item] }));

export const useChat = (key: string) =>
    useSyncExternalStore(subscribe, () => getChat(key));

export const isChatBusy = (key: string) => getChat(key).status !== 'idle';

export const appendUserMessage = (
    key: string,
    text: string,
    images: { name: string; dataUrl: string }[] = [],
    files: { name: string; size: number }[] = []
) => {
    push(key, {
        kind: 'user',
        id: generateId(),
        text,
        images,
        ...(files.length ? { files } : {}),
    });
    update(key, (chat) => ({
        ...chat,
        status: 'starting',
        ...(chat.chatId
            ? {}
            : {
                  chatId: generateId(),
                  createdAt: Date.now(),
                  title:
                      text.trim().replace(/\s+/g, ' ').slice(0, 40) ||
                      images[0]?.name ||
                      files[0]?.name ||
                      '未命名对话',
              }),
    }));
};

export const appendNotice = (
    key: string,
    tone: 'error' | 'info',
    text: string
) => push(key, { kind: 'notice', id: generateId(), tone, text });

export const markSendFailed = (key: string, error: string) => {
    update(key, (chat) => ({ ...chat, status: 'idle', runId: undefined }));
    appendNotice(key, 'error', error);
};

export const setSentMemory = (key: string, sentMemory: string) =>
    update(key, (chat) => ({ ...chat, sentMemory }));

export const appendMemoryItem = (
    key: string,
    memory: { id: string; text: string },
    masked: boolean
) =>
    push(key, {
        kind: 'memory',
        id: generateId(),
        memoryId: memory.id,
        text: memory.text,
        masked,
    });

export const markMemoryWithdrawn = (key: string, itemId: string) =>
    update(key, (chat) => ({
        ...chat,
        items: chat.items.map((item) =>
            item.kind === 'memory' && item.id === itemId
                ? { ...item, withdrawn: true }
                : item
        ),
    }));

export const setConsolidatedUpTo = (key: string, index: number) =>
    update(key, (chat) => ({ ...chat, consolidatedUpTo: index }));

export const setConsolidating = (key: string, consolidating: boolean) =>
    update(key, (chat) => ({ ...chat, consolidating }));

export const appendConsolidationItem = (
    key: string,
    card: { previous?: boolean; archiveTitle?: string; changes: MemoryChange[] }
) =>
    push(key, { kind: 'consolidation', id: generateId(), undone: [], ...card });

export const markConsolidationUndone = (
    key: string,
    itemId: string,
    index: number
) =>
    update(key, (chat) => ({
        ...chat,
        items: chat.items.map((item) =>
            item.kind === 'consolidation' && item.id === itemId
                ? { ...item, undone: [...item.undone, index] }
                : item
        ),
    }));

export const appendDelegation = (
    key: string,
    item: Omit<DelegationItem, 'kind' | 'id' | 'status' | 'progress'>
): string => {
    const id = generateId();
    push(key, {
        kind: 'delegation',
        id,
        status: 'confirm',
        progress: [],
        ...item,
    });
    return id;
};

export const updateDelegation = (
    key: string,
    itemId: string,
    patch:
        | Partial<DelegationItem>
        | ((item: DelegationItem) => Partial<DelegationItem>)
) =>
    update(key, (chat) => ({
        ...chat,
        items: chat.items.map((item) =>
            item.kind === 'delegation' && item.id === itemId
                ? {
                      ...item,
                      ...(typeof patch === 'function' ? patch(item) : patch),
                  }
                : item
        ),
    }));

export const appendSkillInstall = (
    key: string,
    item: Omit<SkillInstallItem, 'kind' | 'id' | 'status'>
): string => {
    const id = generateId();
    push(key, { kind: 'skill-install', id, status: 'confirm', ...item });
    return id;
};

export const updateSkillInstall = (
    key: string,
    itemId: string,
    patch: Partial<SkillInstallItem>
) =>
    update(key, (chat) => ({
        ...chat,
        items: chat.items.map((item) =>
            item.kind === 'skill-install' && item.id === itemId
                ? { ...item, ...patch }
                : item
        ),
    }));

export const appendPluginInstall = (
    key: string,
    item: Omit<PluginInstallItem, 'kind' | 'id' | 'status'>
): string => {
    const id = generateId();
    push(key, { kind: 'plugin-install', id, status: 'checking', ...item });
    return id;
};

export const updatePluginInstall = (
    key: string,
    itemId: string,
    patch: Partial<PluginInstallItem>
) =>
    update(key, (chat) => ({
        ...chat,
        items: chat.items.map((item) =>
            item.kind === 'plugin-install' && item.id === itemId
                ? { ...item, ...patch }
                : item
        ),
    }));

export const appendSqlCard = (
    key: string,
    item: Omit<SqlCardItem, 'kind' | 'id'>
): string => {
    const id = generateId();
    push(key, { kind: 'sql-card', id, ...item });
    return id;
};

export const updateSqlCard = (
    key: string,
    itemId: string,
    patch: Partial<SqlCardItem>
) =>
    update(key, (chat) => ({
        ...chat,
        items: chat.items.map((item) =>
            item.kind === 'sql-card' && item.id === itemId
                ? { ...item, ...patch }
                : item
        ),
    }));

export const findSqlCard = (key: string, itemId: string) =>
    getChat(key).items.find(
        (item): item is SqlCardItem =>
            item.kind === 'sql-card' && item.id === itemId
    );

export const resetChat = (key: string) => {
    chats.delete(key);
    emit();
};

export const addProposal = (
    key: string,
    summary: string,
    items: AiProposalItem[]
): number => {
    const id = generateId();
    let number = 0;
    update(key, (chat) => {
        number = chat.proposalCount + 1;
        return {
            ...chat,
            proposalCount: number,
            proposals: {
                ...chat.proposals,
                [id]: {
                    id,
                    number,
                    summary,
                    items,
                    status: 'pending',
                    selected: Object.fromEntries(
                        items.map((item) => [item.id, true])
                    ),
                    appliedItemIds: [],
                    createdAt: Date.now(),
                },
            },
            items: [
                ...chat.items,
                { kind: 'proposal', id: generateId(), proposalId: id },
            ],
        };
    });
    return number;
};

export const updateProposal = (
    key: string,
    proposalId: string,
    patch: Partial<ChatProposal>
) =>
    update(key, (chat) => {
        const current = chat.proposals[proposalId];
        if (!current) return chat;
        return {
            ...chat,
            proposals: {
                ...chat.proposals,
                [proposalId]: { ...current, ...patch },
            },
        };
    });

export const handleAiEvent = (event: AiEvent) => {
    const key = event.sessionKey;
    const chat = getChat(key);
    switch (event.type) {
        case 'status':
            update(key, (c) => ({
                ...c,
                status: event.status,
                runId: event.runId,
            }));
            return;
        case 'done':
            update(key, (c) => ({ ...c, status: 'idle', runId: undefined }));
            return;
        case 'error':
            markSendFailed(key, event.error);
            return;
        case 'stopped':
            update(key, (c) => ({ ...c, status: 'idle', runId: undefined }));
            appendNotice(key, 'info', '已停止');
            return;
        case 'session':
            if (chat.dshSessionId === event.sessionId) return;
            update(key, (c) => ({ ...c, dshSessionId: event.sessionId }));
            if (event.resumeFailed) {
                appendNotice(
                    key,
                    'info',
                    'AI 运行环境里已找不到这段对话的上下文，AI 看不到上面的内容，需要的话请把要点再说一遍'
                );
            }
            return;
        case 'event':
            break;
    }
    const stream = event.event;
    switch (stream.type) {
        case 'assistant':
            if (!stream.text.trim() && !stream.reasoning.trim()) return;
            push(key, {
                kind: 'assistant',
                id: generateId(),
                text: stream.text,
                reasoning: stream.reasoning,
            });
            return;
        case 'tool-call':
            push(key, {
                kind: 'tool',
                id: generateId(),
                callId: stream.callId,
                name: stream.name,
                args: stream.arguments,
            });
            return;
        case 'tool-result':
            if (!chat.items.some((i) => i.kind === 'tool')) return;
            update(key, (c) => ({
                ...c,
                items: c.items.map((item) =>
                    item.kind === 'tool' && item.callId === stream.callId
                        ? {
                              ...item,
                              result: stream.reason
                                  ? `${stream.text}\n${stream.reason}`
                                  : stream.text,
                              isError: stream.isError,
                          }
                        : item
                ),
            }));
            return;
        case 'turn-end':
            return;
        case 'compaction':
            appendNotice(
                key,
                'info',
                '对话较长，较早的内容已自动压缩成摘要，最近几轮保留原文'
            );
            return;
    }
};
