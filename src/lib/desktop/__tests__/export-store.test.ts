import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
let progress: ((p: { jobId: string; rows: number }) => void) | undefined;
let chooseResult: { token: string; name: string } | null = {
    token: 'tk',
    name: '结果.csv',
};
let failWrite = false;
let releaseQuery: (() => void) | undefined;

vi.mock('@/lib/desktop/desktop-bridge', () => ({
    desktopBridge: {
        exports: {
            chooseFile: async () => chooseResult,
            onProgress: (listener: typeof progress) => {
                progress = listener;
                return () => {};
            },
            beginResult: async () => {
                calls.push('begin');
            },
            writeResult: async ({ rows }: { rows: unknown[] }) => {
                calls.push(`write ${rows.length}`);
                if (failWrite) throw new Error('磁盘已满');
                return { written: rows.length, full: false };
            },
            finishResult: async () => {
                calls.push('finish');
                return { rows: 12000, bytes: 10, file: '结果.csv', ms: 1 };
            },
            query: ({ jobId }: { jobId: string }) =>
                new Promise((_resolve, reject) => {
                    calls.push('query');
                    progress?.({ jobId, rows: 3000 });
                    releaseQuery = () => reject(new Error('导出已取消'));
                }),
            cancel: async () => {
                calls.push('cancel');
                releaseQuery?.();
                return { status: 'cancelled' };
            },
            reveal: async () => true,
        },
    },
}));

vi.mock('@/lib/desktop/query/query-tabs-store', () => ({
    onTabReleased: () => {},
}));

const store = await import('../query/export-store');

const rows = Array.from({ length: 12000 }, (_, i) => [i]);
const base = {
    name: '结果',
    format: 'csv' as const,
    options: {},
    databaseType: 'postgresql' as never,
    columns: [{ name: 'id' }],
};

beforeEach(() => {
    calls.length = 0;
    failWrite = false;
    chooseResult = { token: 'tk', name: '结果.csv' };
});

describe('导出状态', () => {
    it('当前结果按每批 5000 行交给主进程', async () => {
        await store.startExport({ ...base, tabId: 'a', mode: 'result', rows });
        expect(calls).toEqual([
            'begin',
            'write 5000',
            'write 5000',
            'write 2000',
            'finish',
        ]);
        expect(store.getExportJob('a')).toMatchObject({
            status: 'done',
            rows: 12000,
            file: '结果.csv',
        });
    });

    it('在保存对话框里取消时不开始导出', async () => {
        chooseResult = null;
        expect(
            await store.startExport({
                ...base,
                tabId: 'b',
                mode: 'result',
                rows,
            })
        ).toBe(false);
        expect(store.getExportJob('b')).toBeUndefined();
        expect(calls).toEqual([]);
    });

    it('出错时记下原因', async () => {
        failWrite = true;
        await store.startExport({ ...base, tabId: 'c', mode: 'result', rows });
        expect(store.getExportJob('c')).toMatchObject({
            status: 'error',
            error: '磁盘已满',
        });
    });

    it('整条查询导出显示主进程报来的进度；取消后标为已取消', async () => {
        const running = store.startExport({
            ...base,
            tabId: 'd',
            mode: 'query',
            connection: { host: 'h' } as never,
            sql: 'select 1',
        });
        await vi.waitFor(() =>
            expect(store.getExportJob('d')?.rows).toBe(3000)
        );
        await expect(
            store.startExport({ ...base, tabId: 'd', mode: 'result', rows })
        ).rejects.toThrow('这个标签正在导出');
        await store.cancelExport('d');
        await running;
        expect(store.getExportJob('d')).toMatchObject({ status: 'cancelled' });
        store.dismissExport('d');
        expect(store.getExportJob('d')).toBeUndefined();
    });
});
