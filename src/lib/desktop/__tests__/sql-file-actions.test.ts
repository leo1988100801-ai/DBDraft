import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StoreModule from '../query/query-tabs-store';
import type * as ActionsModule from '../query/sql-file-actions';

let store: typeof StoreModule;
let actions: typeof ActionsModule;
let opened: unknown;
let saved: unknown;
const saveRequests: Record<string, unknown>[] = [];

beforeEach(async () => {
    localStorage.clear();
    saveRequests.length = 0;
    opened = null;
    saved = null;
    vi.resetModules();
    (window as unknown as { chartdbDesktop: unknown }).chartdbDesktop = {
        query: { closeTab: async () => {} },
        sqlFiles: {
            open: async () => {
                if (opened instanceof Error) throw opened;
                return opened;
            },
            save: async (request: Record<string, unknown>) => {
                saveRequests.push(request);
                return saved;
            },
        },
    };
    store = await import('../query/query-tabs-store');
    actions = await import('../query/sql-file-actions');
    store.switchTabsProject('p1');
});

const persisted = () => {
    store.flushTabs();
    return JSON.parse(localStorage.getItem('dbdraft-query-tabs:p1') ?? '{}');
};
const readTabs = () => persisted().tabs;
const tabs = readTabs;
const readActive = () => persisted().activeId;

describe('查询标签的 SQL 文件', () => {
    it('打开的文件进新标签：标签名是文件名，关联路径和 BOM，连接沿用当前查询标签', async () => {
        store.openTab({ connectionId: 'c1' });
        opened = {
            path: 'D:\\sql\\报表.sql',
            name: '报表.sql',
            content: 'select 1;',
            bom: true,
        };
        expect(await actions.openSqlFile()).toMatchObject({
            status: 'done',
            name: '报表.sql',
        });
        expect(tabs().at(-1)).toMatchObject({
            title: '报表.sql',
            sql: 'select 1;',
            filePath: 'D:\\sql\\报表.sql',
            fileBom: true,
            connectionId: 'c1',
        });
    });

    it('同一个文件已经打开时切到那个标签，不再新建', async () => {
        opened = {
            path: 'D:\\sql\\a.sql',
            name: 'a.sql',
            content: '',
            bom: false,
        };
        await actions.openSqlFile();
        const first = tabs().at(-1).id;
        store.openTab();
        opened = {
            path: 'd:/SQL/A.sql',
            name: 'A.sql',
            content: '',
            bom: false,
        };
        expect(await actions.openSqlFile()).toMatchObject({ switched: true });
        expect(tabs()).toHaveLength(2);
        expect(readActive()).toBe(first);
    });

    it('取消和报错：取消不改动，报错时去掉通道名前缀只留原因', async () => {
        expect(await actions.openSqlFile()).toEqual({ status: 'cancelled' });
        opened = new Error(
            "Error invoking remote method 'sql-file:open': Error: 文件有 12.0 MB，超过 10 MB"
        );
        expect(await actions.openSqlFile()).toEqual({
            status: 'error',
            message: '文件有 12.0 MB，超过 10 MB',
        });
        expect(readTabs() ?? []).toHaveLength(0);
    });

    it('保存：传当前路径和 BOM，成功后标签关联新文件、标签名改为文件名', async () => {
        const id = store.openTab({ sql: 'old' })!;
        const tab = () => store.findFileTab('D:\\sql\\new.sql');
        saved = { path: 'D:\\sql\\new.sql', name: 'new.sql', bom: false };
        const outcome = await actions.saveSqlFile(
            readTabs().find((t: { id: string }) => t.id === id),
            'select 2;',
            { saveAs: true }
        );
        expect(outcome).toMatchObject({ status: 'done', name: 'new.sql' });
        expect(saveRequests[0]).toMatchObject({
            content: 'select 2;',
            saveAs: true,
            suggestedName: '查询 1',
        });
        expect(tab()).toMatchObject({
            id,
            title: 'new.sql',
            sql: 'select 2;',
            fileBom: false,
        });
    });

    it('保存时取消，标签不变', async () => {
        const id = store.openTab({ sql: 'old' })!;
        const before = readTabs()[0];
        expect(await actions.saveSqlFile(before, 'x')).toEqual({
            status: 'cancelled',
        });
        expect(readTabs()[0]).toEqual(before);
        expect(readTabs()[0].id).toBe(id);
    });

    it('关联文件的标签在重新打开项目后仍带着路径', async () => {
        opened = {
            path: 'D:\\sql\\a.sql',
            name: 'a.sql',
            content: 'x',
            bom: false,
        };
        await actions.openSqlFile();
        store.switchTabsProject('p2');
        store.switchTabsProject('p1');
        expect(store.findFileTab('D:\\sql\\a.sql')?.title).toBe('a.sql');
    });
});
