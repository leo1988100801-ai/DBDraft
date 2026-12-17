import { useSyncExternalStore } from 'react';
import { desktopBridge } from '@/lib/desktop/desktop-bridge';

// 编辑器中间区域的标签：第一个固定是关系图，其余是查询标签和表数据标签。
// 标签名、连接和编辑器里的 SQL 按项目存在本机（不进 .dbm），结果不保存。

export const DIAGRAM_TAB = 'diagram';

export interface QueryTab {
    id: string;
    kind: 'query' | 'table';
    title: string;
    /** 项目里的连接编号，没选时为空。 */
    connectionId?: string;
    /** PostgreSQL 连接默认库以外的库（从对象树打开时）。 */
    database?: string;
    sql: string;
    /** 查询标签关联的 SQL 文件，保存时写回这里。 */
    filePath?: string;
    /** 关联的文件原来带 BOM，保存时保留。 */
    fileBom?: boolean;
    /** 表数据标签浏览的表。 */
    table?: { database?: string; schema?: string; name: string };
    /** 表数据标签的筛选条件和排序（不含 WHERE、ORDER BY 关键字）。 */
    where?: string;
    orderBy?: string;
    /** 查询标签切回了自动提交（默认手动提交）。 */
    autoCommit?: boolean;
}

interface TabsState {
    projectId: string | null;
    tabs: QueryTab[];
    activeId: string;
}

const STORAGE_PREFIX = 'dbdraft-query-tabs:';
const SAVE_DELAY_MS = 400;
const MAX_TABS = 30;

const listeners = new Set<() => void>();
let state: TabsState = { projectId: null, tabs: [], activeId: DIAGRAM_TAB };
let saveTimer: ReturnType<typeof setTimeout> | null = null;

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

const emit = () => listeners.forEach((listener) => listener());

const isTab = (value: unknown): value is QueryTab => {
    const tab = value as QueryTab;
    return (
        !!tab &&
        typeof tab.id === 'string' &&
        /^[\w.:-]{1,80}$/.test(tab.id) &&
        (tab.kind === 'query' || tab.kind === 'table') &&
        typeof tab.title === 'string' &&
        typeof tab.sql === 'string' &&
        (tab.filePath === undefined || typeof tab.filePath === 'string')
    );
};

const load = (projectId: string): Omit<TabsState, 'projectId'> => {
    try {
        const raw = localStorage.getItem(STORAGE_PREFIX + projectId);
        const data = raw ? JSON.parse(raw) : null;
        const tabs = Array.isArray(data?.tabs)
            ? data.tabs.filter(isTab).slice(0, MAX_TABS)
            : [];
        const activeId = tabs.some((t: QueryTab) => t.id === data?.activeId)
            ? data.activeId
            : DIAGRAM_TAB;
        return { tabs, activeId };
    } catch {
        return { tabs: [], activeId: DIAGRAM_TAB };
    }
};

const flush = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    if (!state.projectId) return;
    try {
        localStorage.setItem(
            STORAGE_PREFIX + state.projectId,
            JSON.stringify({ tabs: state.tabs, activeId: state.activeId })
        );
    } catch {
        // 本机存储不可用时只保留在内存里。
    }
};

const setState = (next: TabsState, { saveNow = false } = {}) => {
    state = next;
    if (saveNow) {
        flush();
    } else {
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(flush, SAVE_DELAY_MS);
    }
    emit();
};

const releaseListeners = new Set<(tabId: string) => void>();

/** 标签关闭、切走项目或换连接时通知（释放执行结果等）。 */
export const onTabReleased = (listener: (tabId: string) => void) => {
    releaseListeners.add(listener);
    return () => releaseListeners.delete(listener);
};

// 主进程里按标签保持的数据库会话随标签一起释放。
const releaseSession = (tabId: string) => {
    releaseListeners.forEach((listener) => listener(tabId));
    desktopBridge?.query?.closeTab({ tabId }).catch(() => {});
};

/** 标签换了连接或库：旧会话和结果都不再适用。 */
export const resetTabSession = releaseSession;

// 最近在前台的查询标签：AI 回复里的 SQL 默认插到这里。
let lastQueryId: string | null = null;
const rememberQueryTab = (tab?: QueryTab) => {
    if (tab?.kind === 'query') lastQueryId = tab.id;
};

/** 打开或切换项目时调用；切走的项目的会话一并释放。 */
export const switchTabsProject = (projectId: string | null) => {
    if (state.projectId === projectId) return;
    flush();
    lastQueryId = null;
    state.tabs.forEach((tab) => releaseSession(tab.id));
    state = {
        projectId,
        ...(projectId ? load(projectId) : { tabs: [], activeId: DIAGRAM_TAB }),
    };
    rememberQueryTab(state.tabs.find((t) => t.id === state.activeId));
    emit();
};

const newId = () =>
    `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const nextTitle = (kind: QueryTab['kind'], table?: QueryTab['table']) => {
    if (kind === 'table' && table) return table.name;
    const used = new Set(state.tabs.map((t) => t.title));
    for (let n = 1; ; n++) {
        const title = `查询 ${n}`;
        if (!used.has(title)) return title;
    }
};

export const openTab = (
    init: Partial<Omit<QueryTab, 'id'>> = {}
): string | null => {
    if (!state.projectId) return null;
    if (state.tabs.length >= MAX_TABS) return null;
    const kind = init.kind ?? 'query';
    const tab: QueryTab = {
        id: newId(),
        kind,
        title: init.title ?? nextTitle(kind, init.table),
        connectionId: init.connectionId,
        database: init.database,
        sql: init.sql ?? '',
        table: init.table,
        ...(init.filePath
            ? { filePath: init.filePath, fileBom: !!init.fileBom }
            : {}),
    };
    rememberQueryTab(tab);
    setState(
        { ...state, tabs: [...state.tabs, tab], activeId: tab.id },
        { saveNow: true }
    );
    return tab.id;
};

export const closeTab = (id: string) => {
    const index = state.tabs.findIndex((t) => t.id === id);
    if (index < 0) return;
    const tabs = state.tabs.filter((t) => t.id !== id);
    // 关掉当前标签时切到右边的，没有就切到左边的，最后是关系图。
    const activeId =
        state.activeId !== id
            ? state.activeId
            : ((tabs[index] ?? tabs[index - 1])?.id ?? DIAGRAM_TAB);
    releaseSession(id);
    setState({ ...state, tabs, activeId }, { saveNow: true });
};

export const activateTab = (id: string) => {
    if (id !== DIAGRAM_TAB && !state.tabs.some((t) => t.id === id)) return;
    rememberQueryTab(state.tabs.find((t) => t.id === id));
    if (state.activeId === id) return;
    setState({ ...state, activeId: id }, { saveNow: true });
};

/** 别处的 SQL 要放进哪个查询标签：前台的查询标签，否则最近在前台的那个，再否则最后一个。 */
export const sqlTargetTab = (s: TabsState = state) => {
    const query = (id: string | null) =>
        s.tabs.find((t) => t.id === id && t.kind === 'query');
    return (
        query(s.activeId) ??
        query(lastQueryId) ??
        s.tabs.filter((t) => t.kind === 'query').at(-1)
    );
};

/** 切到最近用过的查询标签，没有时新建一个。 */
export const goToQueryTab = () => {
    const target = sqlTargetTab();
    if (!target) return openTab();
    activateTab(target.id);
    return target.id;
};

/** 插到编辑器光标处；编辑器还没就绪时返回 false。 */
type SqlInserter = (sql: string) => boolean;
const sqlInserters = new Map<string, SqlInserter>();

/** 查询标签登记自己的插入方法，供别处把 SQL 插到光标处。 */
export const registerSqlInserter = (id: string, insert: SqlInserter) => {
    sqlInserters.set(id, insert);
    return () => {
        if (sqlInserters.get(id) === insert) sqlInserters.delete(id);
    };
};

/** 切到查询标签并把 SQL 插到光标处；编辑器还没挂载时接在原有内容后面。 */
export const insertSqlIntoTab = (id: string, sql: string) => {
    const tab = state.tabs.find((t) => t.id === id && t.kind === 'query');
    if (!tab) return false;
    activateTab(id);
    if (!sqlInserters.get(id)?.(sql)) {
        const before = tab.sql.trimEnd();
        updateTab(id, { sql: before ? `${before}\n\n${sql}\n` : `${sql}\n` });
    }
    return true;
};

export const updateTab = (
    id: string,
    patch: Partial<Omit<QueryTab, 'id' | 'kind'>>
) => {
    if (!state.tabs.some((t) => t.id === id)) return;
    setState({
        ...state,
        tabs: state.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    });
};

export const renameTab = (id: string, title: string) => {
    const trimmed = title.trim().slice(0, 60);
    if (trimmed) updateTab(id, { title: trimmed });
};

/** 用这个连接的标签。 */
export const tabIdsOfConnection = (connectionId: string) =>
    state.tabs.filter((t) => t.connectionId === connectionId).map((t) => t.id);

/** 连接被删除时，用它的标签改为未选连接。 */
export const forgetTabConnection = (connectionId: string) => {
    if (!state.tabs.some((t) => t.connectionId === connectionId)) return;
    state.tabs
        .filter((t) => t.connectionId === connectionId)
        .forEach((t) => releaseSession(t.id));
    setState({
        ...state,
        tabs: state.tabs.map((t) =>
            t.connectionId === connectionId
                ? { ...t, connectionId: undefined, database: undefined }
                : t
        ),
    });
};

const samePath = (a: string, b: string) =>
    a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();

/** 关联了这个文件的查询标签。 */
export const findFileTab = (filePath: string) =>
    state.tabs.find(
        (t) =>
            t.kind === 'query' && t.filePath && samePath(t.filePath, filePath)
    );

/** 已打开的标签数是否到了上限。 */
export const tabsFull = () => state.tabs.length >= MAX_TABS;

// 打开后要立即执行的标签（如“查询前 1000 行”）。只在内存里，恢复标签时不会自动执行。
const autoRun = new Set<string>();
export const markAutoRun = (id: string) => autoRun.add(id);
export const takeAutoRun = (id: string) => autoRun.delete(id);

export const flushTabs = flush;

/** 当前打开的项目编号（历史、收藏按项目存在本机）。 */
export const getTabsProjectId = () => state.projectId;

if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', flush);
}

const getState = () => state;

export const useQueryTabs = () => useSyncExternalStore(subscribe, getState);

/** 关系图是否在前台。关系图的快捷键（删除、撤销、查找等）只在前台时生效，免得在查询标签里改到看不见的关系图。 */
export const useDiagramTabActive = () =>
    useSyncExternalStore(
        subscribe,
        () => !state.projectId || state.activeId === DIAGRAM_TAB
    );
