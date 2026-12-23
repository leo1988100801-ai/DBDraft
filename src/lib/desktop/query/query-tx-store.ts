import { useSyncExternalStore } from 'react';
import { DatabaseType } from '@/lib/domain/database-type';
import {
    desktopBridge,
    type QueryTransaction,
    type QueryTransactionNotice,
} from '@/lib/desktop/desktop-bridge';
import { cleanIpcError } from '../connection-profiles';
import { onTabReleased, type QueryTab } from './query-tabs-store';

// 查询标签的事务状态（手动提交时“有未提交的修改”），只在内存里，以主进程返回的为准。

export interface TabTransaction extends QueryTransaction {
    /** 会话空闲超时已释放，未提交的修改已回滚 */
    released?: boolean;
    /** 正在提交或回滚 */
    ending?: 'commit' | 'rollback';
}

const MANUAL_COMMIT_TYPES = new Set<DatabaseType>([
    DatabaseType.POSTGRESQL,
    DatabaseType.COCKROACHDB,
    DatabaseType.MYSQL,
    DatabaseType.MARIADB,
    DatabaseType.SQLITE,
    DatabaseType.SQL_SERVER,
    DatabaseType.ORACLE,
]);

/** 数据库支持手动提交（ClickHouse 没有事务，不支持）。 */
export const supportsManualCommit = (databaseType: DatabaseType) =>
    MANUAL_COMMIT_TYPES.has(databaseType);

/** 查询标签默认手动提交，可以按标签切回自动提交。 */
export const isManualCommit = (
    tab: Pick<QueryTab, 'kind' | 'autoCommit'>,
    databaseType: DatabaseType
) =>
    tab.kind === 'query' &&
    !tab.autoCommit &&
    supportsManualCommit(databaseType);

/** 执行前会先提交前面修改的 DDL 只在 MySQL、MariaDB 上有。 */
export const hasImplicitCommit = (databaseType: DatabaseType) =>
    databaseType === DatabaseType.MYSQL ||
    databaseType === DatabaseType.MARIADB ||
    databaseType === DatabaseType.ORACLE;

const listeners = new Set<() => void>();
const txs = new Map<string, TabTransaction>();

const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

const set = (tabId: string, tx: TabTransaction | undefined) => {
    if (tx && (tx.open || tx.released)) txs.set(tabId, tx);
    else txs.delete(tabId);
    emit();
};

onTabReleased((tabId) => {
    if (txs.has(tabId)) set(tabId, undefined);
});

export const getTabTransaction = (tabId: string) => txs.get(tabId);

export const hasPendingTransaction = (tabId: string) => !!txs.get(tabId)?.open;

/** 这些标签里有未提交修改的。 */
export const pendingTabIds = (tabIds: string[]) =>
    tabIds.filter(hasPendingTransaction);

/** 执行完按主进程返回的状态更新。 */
export const setTabTransaction = (
    tabId: string,
    tx: QueryTransaction | undefined
) => set(tabId, tx ? { open: tx.open, failed: tx.failed } : undefined);

/** 连接断开或被强制断开时会话已丢弃，事务随之丢失。 */
export const markTransactionLost = (tabId: string, error?: string) => {
    if (error?.includes('未提交的事务已丢失') && txs.has(tabId)) {
        set(tabId, undefined);
    }
};

/** 关掉“会话已释放”的提示。 */
export const dismissReleased = (tabId: string) => {
    const tx = txs.get(tabId);
    if (tx?.released) set(tabId, { ...tx, released: false });
};

/** 提交或回滚。返回出错原因，成功时返回 undefined。 */
export const endTabTransaction = async (
    tabId: string,
    action: 'commit' | 'rollback'
): Promise<string | undefined> => {
    const bridge = desktopBridge?.query;
    const call = action === 'commit' ? bridge?.commit : bridge?.rollback;
    const tx = txs.get(tabId);
    if (!call || !tx?.open || tx.ending) return undefined;
    set(tabId, { ...tx, ending: action });
    try {
        const out = await call({ tabId });
        set(tabId, out.transaction);
        if (out.error) {
            return out.transaction.open
                ? out.error
                : `${out.error}（事务已结束，修改没有生效）`;
        }
        return out.lost && action === 'commit'
            ? '会话已经不在了，未提交的修改已回滚'
            : undefined;
    } catch (error) {
        const message = cleanIpcError(error);
        markTransactionLost(tabId, message);
        const now = txs.get(tabId);
        if (now) set(tabId, { ...now, ending: undefined });
        return message;
    }
};

// 有未提交修改时的确认：关闭标签、切换连接、离开项目、关闭窗口前询问提交还是回滚。
export interface TransactionConfirm {
    tabIds: string[];
    /** 要做的操作，如“关闭标签” */
    action: string;
    error?: string;
    busy?: boolean;
}

let confirm: TransactionConfirm | null = null;
let resolveConfirm: ((proceed: boolean) => void) | null = null;

const setConfirm = (next: TransactionConfirm | null) => {
    confirm = next;
    emit();
};

/** 有未提交修改时询问；提交或回滚完成后返回 true，取消返回 false。没有未提交的修改时直接返回 true。 */
export const confirmPendingTransactions = (
    tabIds: string[],
    action: string
): Promise<boolean> => {
    if (!tabIds.length) return Promise.resolve(true);
    resolveConfirm?.(false);
    return new Promise((resolve) => {
        resolveConfirm = resolve;
        setConfirm({ tabIds, action });
    });
};

/**
 * 在确认框里选择提交、回滚或取消；提交出错后已没有未提交的修改时，可以选 continue 继续原来的操作。
 */
export const answerTransactionConfirm = async (
    choice: 'commit' | 'rollback' | 'cancel' | 'continue'
) => {
    const current = confirm;
    if (!current || current.busy) return;
    if (choice === 'commit' || choice === 'rollback') {
        setConfirm({ ...current, busy: true, error: undefined });
        for (const tabId of current.tabIds) {
            const error = await endTabTransaction(tabId, choice);
            if (error) {
                setConfirm({
                    ...current,
                    tabIds: pendingTabIds(current.tabIds),
                    busy: false,
                    error,
                });
                return;
            }
        }
    }
    const resolve = resolveConfirm;
    resolveConfirm = null;
    setConfirm(null);
    resolve?.(choice !== 'cancel');
};

/** 会话空闲提醒和释放通知。 */
export type TransactionNoticeListener = (
    notice: QueryTransactionNotice
) => void;
const noticeListeners = new Set<TransactionNoticeListener>();

export const onTransactionNotice = (listener: TransactionNoticeListener) => {
    noticeListeners.add(listener);
    return () => {
        noticeListeners.delete(listener);
    };
};

desktopBridge?.query?.onTransactionNotice?.((notice) => {
    if (notice.kind === 'idle-released') {
        set(notice.tabId, { open: false, released: true });
    }
    noticeListeners.forEach((listener) => listener(notice));
});

export const useTabTransaction = (tabId: string) =>
    useSyncExternalStore(subscribe, () => txs.get(tabId));

export const useTransactionConfirm = () =>
    useSyncExternalStore(subscribe, () => confirm);
