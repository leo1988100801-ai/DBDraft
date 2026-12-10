import { useSyncExternalStore } from 'react';
import type { DatabaseType } from '@/lib/domain/database-type';
import {
    desktopBridge,
    type CatalogItem,
    type CatalogRef,
} from '@/lib/desktop/desktop-bridge';
import {
    cleanIpcError,
    type ConnectionProfile,
} from '@/lib/desktop/connection-profiles';
import { queryConnection } from './query-connection';

// 对象树的缓存：按“连接 + 节点”保存子节点，展开时才读取，刷新时整棵树重新读。
// 只在内存里，重新打开项目后重新读取。

export interface CatalogEntry {
    status: 'loading' | 'ready' | 'error';
    items: CatalogItem[];
    error?: string;
}

const EMPTY: CatalogEntry = { status: 'loading', items: [] };

const entries = new Map<string, CatalogEntry>();
const inflight = new Map<string, Promise<CatalogEntry>>();
const listeners = new Set<() => void>();
let version = 0;

const emit = () => {
    version += 1;
    listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

export const catalogKey = (connectionId: string, node: CatalogRef) =>
    [
        connectionId,
        node.kind,
        node.database ?? '',
        node.schema ?? '',
        node.name ?? '',
    ].join('\u0001');

export const loadCatalog = async (
    databaseType: DatabaseType,
    profile: ConnectionProfile,
    node: CatalogRef,
    { force = false } = {}
): Promise<CatalogEntry> => {
    const key = catalogKey(profile.id, node);
    const existing = entries.get(key);
    const pending = inflight.get(key);
    if (pending && !force) return pending;
    if (existing && !force && existing.status === 'ready') return existing;
    const request = readCatalog(databaseType, profile, node, key);
    inflight.set(key, request);
    try {
        return await request;
    } finally {
        if (inflight.get(key) === request) inflight.delete(key);
    }
};

const readCatalog = async (
    databaseType: DatabaseType,
    profile: ConnectionProfile,
    node: CatalogRef,
    key: string
): Promise<CatalogEntry> => {
    const existing = entries.get(key);
    const catalog = desktopBridge?.catalog;
    if (!catalog) {
        const entry: CatalogEntry = {
            status: 'error',
            items: [],
            error: '当前环境不支持浏览数据库',
        };
        entries.set(key, entry);
        emit();
        return entry;
    }
    entries.set(key, { status: 'loading', items: existing?.items ?? [] });
    emit();
    let entry: CatalogEntry;
    try {
        const items = await catalog.children({
            databaseType,
            connection: queryConnection(databaseType, profile, node.database),
            node,
        });
        entry = { status: 'ready', items };
    } catch (error) {
        entry = { status: 'error', items: [], error: cleanIpcError(error) };
    }
    // 读取期间被刷新清掉了：结果作废，不写回缓存。
    if (inflight.has(key)) entries.set(key, entry);
    emit();
    return entry;
};

/** 刷新：丢掉这个连接已读的所有节点，展开着的节点会重新读取。 */
export const clearCatalog = (connectionId: string) => {
    for (const key of [...entries.keys()]) {
        if (key.startsWith(`${connectionId}\u0001`)) entries.delete(key);
    }
    for (const key of [...inflight.keys()]) {
        if (key.startsWith(`${connectionId}\u0001`)) inflight.delete(key);
    }
    emit();
};

export const getCatalogEntry = (connectionId: string, node: CatalogRef) =>
    entries.get(catalogKey(connectionId, node));

export const useCatalogEntry = (
    connectionId: string,
    node: CatalogRef
): CatalogEntry => {
    useSyncExternalStore(subscribe, () => version);
    return entries.get(catalogKey(connectionId, node)) ?? EMPTY;
};
