import { describe, expect, it, vi } from 'vitest';
import { DatabaseType } from '@/lib/domain/database-type';

// 模拟主进程：同一标签一次只接一个请求，每个请求要过一会儿才返回。
const calls: string[] = [];
let busy = false;
const slow = <T>(name: string, value: T) => {
    calls.push(name);
    if (busy) {
        return Promise.reject(
            new Error(
                "Error invoking remote method 'query:execute': Error: 该标签正在执行，请等待完成或先取消"
            )
        );
    }
    busy = true;
    return new Promise<T>((resolve) =>
        setTimeout(() => {
            busy = false;
            resolve(value);
        }, 20)
    );
};

vi.mock('@/lib/desktop/desktop-bridge', () => ({
    desktopBridge: {
        query: {
            execute: () =>
                slow('execute', {
                    queryId: `q${calls.length}`,
                    statementCount: 1,
                    results: [
                        {
                            index: 0,
                            statement: 'select 1',
                            columns: [{ name: 'n' }],
                            rows: [[1]],
                            fetched: 1,
                            done: false,
                            ms: 1,
                        },
                    ],
                }),
            fetchMore: () =>
                slow('fetchMore', {
                    rows: [[2]],
                    fetched: 2,
                    done: false,
                    limited: false,
                }),
            closeResult: () => slow('closeResult', undefined),
            cancel: () => Promise.resolve({ status: 'idle' }),
        },
    },
}));

const request = {
    tabId: 't1',
    databaseType: DatabaseType.POSTGRESQL,
    connection: { host: 'h' },
    sql: 'select 1',
    scope: 'statement' as const,
    offset: 0,
};

describe('查询执行状态', () => {
    it('重新执行不和关闭旧结果、继续读取抢同一个会话', async () => {
        const store = await import('@/lib/desktop/query/query-run-store');
        await store.runQuery(request);
        expect(store.getRun('t1')?.result?.queryId).toBeTruthy();

        // 上次结果还有没读完的行时再执行：不另发关闭请求。
        await store.runQuery(request);
        expect(store.getRun('t1')?.error).toBeUndefined();

        // 正在继续读取时执行：等读取结束再执行。
        const fetching = store.fetchMoreRows('t1');
        await store.runQuery(request);
        await fetching;
        const run = store.getRun('t1');
        expect(run?.error).toBeUndefined();
        expect(run?.result?.results[0].rows).toEqual([[1]]);
        expect(calls).toEqual(['execute', 'execute', 'fetchMore', 'execute']);
    });
});
