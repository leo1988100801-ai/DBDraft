import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StoreModule from '../query/query-tabs-store';

type Store = typeof StoreModule;

const closed: string[] = [];
let store: Store;

beforeEach(async () => {
    closed.length = 0;
    localStorage.clear();
    vi.resetModules();
    (window as unknown as { chartdbDesktop: unknown }).chartdbDesktop = {
        query: {
            closeTab: async ({ tabId }: { tabId: string }) => {
                closed.push(tabId);
            },
        },
    };
    store = await import('../query/query-tabs-store');
});

const read = (projectId: string) =>
    JSON.parse(localStorage.getItem(`dbdraft-query-tabs:${projectId}`) ?? '{}');

describe('查询标签', () => {
    it('没有项目时不能新建标签', () => {
        expect(store.openTab()).toBeNull();
    });

    it('新建的标签按“查询 N”编号，并切到新标签', () => {
        store.switchTabsProject('p1');
        const a = store.openTab();
        const b = store.openTab();
        store.closeTab(a!);
        const c = store.openTab();
        const saved = read('p1');
        expect(saved.tabs.map((t: { title: string }) => t.title)).toEqual([
            '查询 2',
            '查询 1',
        ]);
        expect(saved.activeId).toBe(c);
        expect(b).not.toBe(c);
    });

    it('关闭当前标签时切到右边的，没有就切到左边的，最后回到关系图', () => {
        store.switchTabsProject('p1');
        const a = store.openTab()!;
        const b = store.openTab()!;
        const c = store.openTab()!;
        store.activateTab(b);
        store.closeTab(b);
        expect(read('p1').activeId).toBe(c);
        store.closeTab(c);
        expect(read('p1').activeId).toBe(a);
        store.closeTab(a);
        expect(read('p1').activeId).toBe(store.DIAGRAM_TAB);
        expect(closed).toEqual([b, c, a]);
    });

    it('标签名、连接和 SQL 存在本机，重新打开项目后恢复；切换项目时释放会话', async () => {
        store.switchTabsProject('p1');
        const a = store.openTab({ connectionId: 'c1' })!;
        store.updateTab(a, { sql: 'SELECT 1' });
        store.renameTab(a, '  月报  ');
        store.switchTabsProject('p2');
        expect(closed).toEqual([a]);
        expect(read('p1').tabs[0]).toMatchObject({
            id: a,
            title: '月报',
            connectionId: 'c1',
            sql: 'SELECT 1',
        });

        vi.resetModules();
        store = await import('../query/query-tabs-store');
        store.switchTabsProject('p1');
        store.openTab();
        expect(read('p1').tabs.map((t: { id: string }) => t.id)[0]).toBe(a);
    });

    it('空名字不改名；连接删除后标签改为未选连接', () => {
        store.switchTabsProject('p1');
        const a = store.openTab({ connectionId: 'c1' })!;
        store.renameTab(a, '   ');
        store.forgetTabConnection('c1');
        store.flushTabs();
        expect(read('p1').tabs[0].title).toBe('查询 1');
        expect(read('p1').tabs[0].connectionId).toBeUndefined();
        expect(closed).toEqual([a]);
    });

    it('本机存的数据损坏或不合法时忽略', () => {
        localStorage.setItem(
            'dbdraft-query-tabs:p1',
            JSON.stringify({
                tabs: [
                    { id: 'bad id!', kind: 'query', title: 'x', sql: '' },
                    { id: 'ok', kind: 'query', title: '好', sql: '' },
                    { id: 'k', kind: 'chart', title: 'x', sql: '' },
                ],
                activeId: 'missing',
            })
        );
        store.switchTabsProject('p1');
        store.flushTabs();
        expect(read('p1')).toEqual({
            tabs: [{ id: 'ok', kind: 'query', title: '好', sql: '' }],
            activeId: store.DIAGRAM_TAB,
        });
        localStorage.setItem('dbdraft-query-tabs:p2', '{坏的');
        store.switchTabsProject('p2');
        store.flushTabs();
        expect(read('p2')).toEqual({ tabs: [], activeId: store.DIAGRAM_TAB });
    });
});
