import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StoreModule from '@/lib/desktop/query/query-history-store';

let store: typeof StoreModule;

const entry = (sql: string, at = 1) => ({
    sql,
    connectionId: 'c1',
    connectionName: '测试库',
    at,
    ms: 10,
    ok: true,
});

beforeEach(async () => {
    localStorage.clear();
    vi.resetModules();
    store = await import('@/lib/desktop/query/query-history-store');
});

describe('执行历史', () => {
    it('新的在前；连续执行同一条只留一条', () => {
        store.addHistory('p1', entry('select 1', 1));
        store.addHistory('p1', entry('select 2', 2));
        store.addHistory('p1', entry('select 2', 3));
        const list = store.getHistory('p1');
        expect(list.map((e) => [e.sql, e.at])).toEqual([
            ['select 2', 3],
            ['select 1', 1],
        ]);
    });

    it('按项目分开存，重新加载后仍在，空语句不记', async () => {
        store.addHistory('p1', entry('select 1'));
        store.addHistory('p2', entry('select 2'));
        store.addHistory('p1', entry('   '));
        vi.resetModules();
        const reloaded =
            await import('@/lib/desktop/query/query-history-store');
        expect(reloaded.getHistory('p1').map((e) => e.sql)).toEqual([
            'select 1',
        ]);
        expect(reloaded.getHistory('p2').map((e) => e.sql)).toEqual([
            'select 2',
        ]);
    });

    it(`最多保留 ${500} 条，可删除和清空`, () => {
        for (let i = 0; i < store.MAX_HISTORY + 5; i++) {
            store.addHistory('p1', entry(`select ${i}`, i));
        }
        const list = store.getHistory('p1');
        expect(list).toHaveLength(store.MAX_HISTORY);
        expect(list[0].sql).toBe(`select ${store.MAX_HISTORY + 4}`);
        store.removeHistory('p1', list[0].id);
        expect(store.getHistory('p1')).toHaveLength(store.MAX_HISTORY - 1);
        store.clearHistory('p1');
        expect(store.getHistory('p1')).toEqual([]);
    });

    it('本机存储里的坏数据被忽略', async () => {
        localStorage.setItem(
            'dbdraft-query-history:p9',
            JSON.stringify([{ id: 1 }, null, { id: 'a', sql: 'select 1' }])
        );
        expect(store.getHistory('p9').map((e) => e.sql)).toEqual(['select 1']);
        localStorage.setItem('dbdraft-query-favorites:p9', '{坏的');
        expect(store.getFavorites('p9')).toEqual([]);
    });
});

describe('收藏', () => {
    it('默认名取第一行非注释内容；同一段 SQL 只收藏一次；可改名和删除', () => {
        const first = store.addFavorite('p1', {
            sql: '-- 月活\nselect count(*) from users\n',
        });
        expect(first?.name).toBe('select count(*) from users');
        // 结尾多一个分号仍算同一段 SQL（历史里记的语句不带分号）。
        const again = store.addFavorite('p1', {
            sql: '-- 月活\nselect count(*) from users;  ',
        });
        expect(again?.id).toBe(first?.id);
        expect(store.getFavorites('p1')).toHaveLength(1);
        expect(
            store.isFavoriteSql('p1', '-- 月活\nselect count(*) from users')
        ).toBe(true);
        store.renameFavorite('p1', first!.id, '  月活用户  ');
        expect(store.getFavorites('p1')[0].name).toBe('月活用户');
        store.renameFavorite('p1', first!.id, '   ');
        expect(store.getFavorites('p1')[0].name).toBe('月活用户');
        store.removeFavorite('p1', first!.id);
        expect(store.getFavorites('p1')).toEqual([]);
        expect(store.addFavorite('p1', { sql: '  ' })).toBeNull();
    });
});
