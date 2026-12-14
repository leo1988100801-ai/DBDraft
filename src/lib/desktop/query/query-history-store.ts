import { useSyncExternalStore } from 'react';

// 查询标签的执行历史和收藏的 SQL，按项目存在本机（不进 .dbm），重启后仍在。

export interface HistoryEntry {
    id: string;
    sql: string;
    connectionId?: string;
    connectionName?: string;
    database?: string;
    at: number;
    ms: number;
    ok: boolean;
    /** 最后一条语句返回的行数（已取到的） */
    rows?: number;
    error?: string;
    /** 命令行执行的记录 */
    source?: 'cli';
    /** 命令行导出到的文件名 */
    file?: string;
}

export interface FavoriteEntry {
    id: string;
    name: string;
    sql: string;
    connectionId?: string;
    createdAt: number;
}

const HISTORY_PREFIX = 'dbdraft-query-history:';
const FAVORITE_PREFIX = 'dbdraft-query-favorites:';
export const MAX_HISTORY = 500;
const MAX_FAVORITES = 500;
const MAX_SQL = 20000;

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

const cache = new Map<string, unknown[]>();

const read = <T>(key: string, valid: (v: T) => boolean): T[] => {
    const cached = cache.get(key);
    if (cached) return cached as T[];
    let list: T[] = [];
    try {
        const data = JSON.parse(localStorage.getItem(key) ?? '[]');
        list = Array.isArray(data) ? data.filter(valid) : [];
    } catch {
        list = [];
    }
    cache.set(key, list);
    return list;
};

const write = <T>(key: string, list: T[]) => {
    cache.set(key, list);
    try {
        localStorage.setItem(key, JSON.stringify(list));
    } catch {
        // 本机存储满了或不可用时只保留在内存里。
    }
    emit();
};

const isHistory = (v: HistoryEntry) =>
    !!v && typeof v.id === 'string' && typeof v.sql === 'string';
const isFavorite = (v: FavoriteEntry) =>
    !!v &&
    typeof v.id === 'string' &&
    typeof v.sql === 'string' &&
    typeof v.name === 'string';

/** 比较 SQL 是否相同时忽略首尾空白和结尾的分号。 */
export const sqlKey = (sql: string) =>
    sql
        .trim()
        .replace(/[;\s]+$/, '')
        .trim();

const newId = () =>
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export const getHistory = (projectId: string) =>
    read<HistoryEntry>(HISTORY_PREFIX + projectId, isHistory);

export const getFavorites = (projectId: string) =>
    read<FavoriteEntry>(FAVORITE_PREFIX + projectId, isFavorite);

/** 新的在前；和上一条完全相同的 SQL 只更新时间和结果。 */
export const addHistory = (
    projectId: string,
    entry: Omit<HistoryEntry, 'id'>
) => {
    const sql = entry.sql.trim().slice(0, MAX_SQL);
    if (!sql) return;
    const list = getHistory(projectId);
    const rest =
        list[0] &&
        sqlKey(list[0].sql) === sqlKey(sql) &&
        list[0].connectionId === entry.connectionId
            ? list.slice(1)
            : list;
    write(
        HISTORY_PREFIX + projectId,
        [{ ...entry, sql, id: newId() }, ...rest].slice(0, MAX_HISTORY)
    );
};

// 命令行的记录由主进程存，打开历史面板或窗口重新获得焦点时取一次。
const cliCache = new Map<string, HistoryEntry[]>();
const queryBridge = () =>
    typeof window === 'undefined' ? undefined : window.chartdbDesktop?.query;

export const loadCliHistory = async (projectId: string) => {
    const bridge = queryBridge();
    if (!bridge?.cliHistory) return;
    try {
        const list = await bridge.cliHistory(projectId);
        cliCache.set(
            projectId,
            Array.isArray(list) ? list.filter(isHistory) : []
        );
        emit();
    } catch {
        // 读不到时只显示界面里的历史。
    }
};

/** 界面执行的和命令行执行的合在一起，按时间新的在前。 */
export const getMergedHistory = (projectId: string): HistoryEntry[] => {
    const local = getHistory(projectId);
    const cli = cliCache.get(projectId) ?? [];
    if (!cli.length) return local;
    return [...local, ...cli]
        .sort((a, b) => b.at - a.at)
        .slice(0, MAX_HISTORY * 2);
};

export const removeHistory = (projectId: string, id: string) => {
    const cli = cliCache.get(projectId);
    if (cli?.some((e) => e.id === id)) {
        cliCache.set(
            projectId,
            cli.filter((e) => e.id !== id)
        );
        emit();
        queryBridge()
            ?.removeCliHistory?.(projectId, id)
            .catch(() => {});
        return;
    }
    write(
        HISTORY_PREFIX + projectId,
        getHistory(projectId).filter((e) => e.id !== id)
    );
};

export const clearHistory = (projectId: string) => {
    if (cliCache.get(projectId)?.length) {
        cliCache.set(projectId, []);
        queryBridge()
            ?.clearCliHistory?.(projectId)
            .catch(() => {});
    }
    write(HISTORY_PREFIX + projectId, []);
};

/** 默认用第一行非注释内容当名字。 */
export const defaultFavoriteName = (sql: string) => {
    const line =
        sql
            .split('\n')
            .map((l) => l.trim())
            .find((l) => l && !l.startsWith('--')) ?? 'SQL';
    return line.length > 40 ? `${line.slice(0, 40)}…` : line;
};

export const addFavorite = (
    projectId: string,
    {
        sql,
        name,
        connectionId,
    }: Pick<FavoriteEntry, 'sql' | 'connectionId'> & {
        name?: string;
    }
): FavoriteEntry | null => {
    const text = sql.trim().slice(0, MAX_SQL);
    if (!text) return null;
    const list = getFavorites(projectId);
    const existing = list.find((f) => sqlKey(f.sql) === sqlKey(text));
    if (existing) return existing;
    const entry: FavoriteEntry = {
        id: newId(),
        name: (name?.trim() || defaultFavoriteName(text)).slice(0, 80),
        sql: text,
        connectionId,
        createdAt: Date.now(),
    };
    write(
        FAVORITE_PREFIX + projectId,
        [entry, ...list].slice(0, MAX_FAVORITES)
    );
    return entry;
};

export const isFavoriteSql = (projectId: string, sql: string) =>
    getFavorites(projectId).some((f) => sqlKey(f.sql) === sqlKey(sql));

export const renameFavorite = (projectId: string, id: string, name: string) => {
    const trimmed = name.trim().slice(0, 80);
    if (!trimmed) return;
    write(
        FAVORITE_PREFIX + projectId,
        getFavorites(projectId).map((f) =>
            f.id === id ? { ...f, name: trimmed } : f
        )
    );
};

export const removeFavorite = (projectId: string, id: string) =>
    write(
        FAVORITE_PREFIX + projectId,
        getFavorites(projectId).filter((f) => f.id !== id)
    );

/** 让组件在历史或收藏变化时重新渲染。 */
export const useHistoryVersion = () =>
    useSyncExternalStore(subscribe, () => version);
