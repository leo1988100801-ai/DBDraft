import { useSyncExternalStore } from 'react';
import type { DatabaseType } from '@/lib/domain/database-type';
import {
    desktopBridge,
    type DatabaseConnection,
    type ExplainResult,
    type QueryExecuteResult,
} from '@/lib/desktop/desktop-bridge';
import { getTabsProjectId, onTabReleased } from './query-tabs-store';
import { addHistory } from './query-history-store';
import { markTransactionLost, setTabTransaction } from './query-tx-store';
import { cleanIpcError } from '../connection-profiles';

// 每个查询标签最近一次执行的状态和结果，只在内存里。

export type RunScope = 'statement' | 'selection' | 'all';

export interface QueryRun {
    status: 'running' | 'done';
    scope: RunScope;
    sql: string;
    /** 执行的 SQL 在编辑器全文中的起始位置，用来标出错位置。 */
    offset: number;
    startedAt: number;
    finishedAt?: number;
    cancelling?: boolean;
    result?: QueryExecuteResult;
    /** 分析执行计划：只看计划，或实际执行并分析。 */
    explain?: 'plan' | 'analyze';
    plan?: ExplainResult;
    /** 整次执行失败（连不上、只读拦截等），不是某条语句的错误。 */
    error?: string;
    /** 正在取下一批。 */
    fetching?: boolean;
    fetchError?: string;
}

const listeners = new Set<() => void>();
const runs = new Map<string, QueryRun>();
// 每次执行的序号，晚到的旧结果直接丢掉。
const tokens = new Map<string, number>();
// 正在取下一批的请求：主进程同一标签一次只接一个请求，执行前要等它结束。
const fetches = new Map<string, Promise<unknown>>();

const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

const set = (tabId: string, run: QueryRun | undefined) => {
    if (run) runs.set(tabId, run);
    else runs.delete(tabId);
    emit();
};

const releaseResult = (tabId: string, run?: QueryRun) => {
    const queryId = run?.result?.queryId;
    if (queryId) {
        desktopBridge?.query?.closeResult({ tabId, queryId }).catch(() => {});
    }
};

onTabReleased((tabId) => {
    tokens.delete(tabId);
    if (runs.has(tabId)) set(tabId, undefined);
});

export const getRun = (tabId: string) => runs.get(tabId);

export const isRunning = (tabId: string) =>
    runs.get(tabId)?.status === 'running';

export const runQuery = async ({
    tabId,
    databaseType,
    connection,
    sql,
    scope,
    offset,
    manualCommit,
    history,
}: {
    tabId: string;
    databaseType: DatabaseType;
    connection: DatabaseConnection;
    sql: string;
    scope: RunScope;
    offset: number;
    /** 手动提交：写语句前自动开始事务。 */
    manualCommit?: boolean;
    /** 记入执行历史（查询标签传，表数据标签不传）。 */
    history?: {
        connectionId: string;
        connectionName: string;
        database?: string;
    };
}) => {
    const projectId = getTabsProjectId();
    const bridge = desktopBridge?.query;
    if (!bridge || isRunning(tabId) || !sql.trim()) return;
    const token = (tokens.get(tabId) ?? 0) + 1;
    tokens.set(tabId, token);
    // 旧结果的游标由主进程在执行前关闭；这里再发关闭请求会和执行抢同一个会话。
    const base: QueryRun = {
        status: 'running',
        scope,
        sql,
        offset,
        startedAt: Date.now(),
    };
    set(tabId, base);
    let next: QueryRun;
    try {
        await fetches.get(tabId)?.catch(() => {});
        const result = await bridge.execute({
            tabId,
            databaseType,
            connection,
            sql,
            ...(manualCommit ? { manualCommit } : {}),
        });
        next = { ...base, status: 'done', result, finishedAt: Date.now() };
        if (result.transaction) setTabTransaction(tabId, result.transaction);
    } catch (error) {
        next = {
            ...base,
            status: 'done',
            error: cleanIpcError(error),
            finishedAt: Date.now(),
        };
        markTransactionLost(tabId, next.error);
    }
    if (history && projectId) {
        const results = next.result?.results ?? [];
        const failed = results.find((r) => r.error);
        const last = results[results.length - 1];
        addHistory(projectId, {
            sql,
            ...history,
            at: base.startedAt,
            ms: (next.finishedAt ?? Date.now()) - base.startedAt,
            ok: !next.error && !failed,
            ...(last?.columns ? { rows: last.fetched ?? 0 } : {}),
            ...(next.error || failed?.error
                ? { error: (next.error ?? failed?.error)!.slice(0, 300) }
                : {}),
        });
    }
    if (tokens.get(tabId) !== token) {
        releaseResult(tabId, next);
        return;
    }
    set(tabId, next);
};

export const explainQuery = async ({
    tabId,
    databaseType,
    connection,
    sql,
    offset,
    analyze,
}: {
    tabId: string;
    databaseType: DatabaseType;
    connection: DatabaseConnection;
    sql: string;
    offset: number;
    analyze: boolean;
}) => {
    const bridge = desktopBridge?.query;
    if (!bridge?.explain || isRunning(tabId) || !sql.trim()) return;
    const token = (tokens.get(tabId) ?? 0) + 1;
    tokens.set(tabId, token);
    const base: QueryRun = {
        status: 'running',
        scope: 'statement',
        sql,
        offset,
        startedAt: Date.now(),
        explain: analyze ? 'analyze' : 'plan',
    };
    set(tabId, base);
    let next: QueryRun;
    try {
        await fetches.get(tabId)?.catch(() => {});
        const plan = await bridge.explain({
            tabId,
            databaseType,
            connection,
            sql,
            analyze,
        });
        next = { ...base, status: 'done', plan, finishedAt: Date.now() };
    } catch (error) {
        next = {
            ...base,
            status: 'done',
            error: cleanIpcError(error),
            finishedAt: Date.now(),
        };
        markTransactionLost(tabId, next.error);
    }
    if (tokens.get(tabId) === token) set(tabId, next);
};

export const cancelRun = async (tabId: string) => {
    const run = runs.get(tabId);
    if (!run || run.status !== 'running' || run.cancelling) return;
    set(tabId, { ...run, cancelling: true });
    await desktopBridge?.query?.cancel({ tabId }).catch(() => {});
};

/** 取最后一条语句的下一批行，追加到结果里。 */
export const fetchMoreRows = async (tabId: string) => {
    const run = runs.get(tabId);
    const result = run?.result;
    const last = result?.results[result.results.length - 1];
    if (
        !run ||
        !result ||
        !last?.columns ||
        last.done ||
        run.status !== 'done' ||
        run.fetching
    ) {
        return;
    }
    const token = tokens.get(tabId);
    set(tabId, { ...run, fetching: true, fetchError: undefined });
    let patch: Partial<QueryRun>;
    try {
        const request = desktopBridge!.query!.fetchMore({
            tabId,
            queryId: result.queryId,
        });
        fetches.set(tabId, request);
        const batch = await request.finally(() => {
            if (fetches.get(tabId) === request) fetches.delete(tabId);
        });
        const current = runs.get(tabId)!.result!;
        const index = current.results.length - 1;
        const target = current.results[index];
        patch = {
            result: {
                ...current,
                results: current.results.map((r, i) =>
                    i === index
                        ? {
                              ...target,
                              rows: [...(target.rows ?? []), ...batch.rows],
                              fetched: batch.fetched,
                              done: batch.done,
                              limited: batch.limited,
                              extraResults: batch.extraResults,
                          }
                        : r
                ),
            },
        };
    } catch (error) {
        patch = {
            fetchError: cleanIpcError(error),
        };
    }
    const now = runs.get(tabId);
    if (!now || tokens.get(tabId) !== token) return;
    set(tabId, { ...now, ...patch, fetching: false });
};

export const useQueryRun = (tabId: string) =>
    useSyncExternalStore(subscribe, () => runs.get(tabId));
