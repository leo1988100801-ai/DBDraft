import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../../../../electron/db/index.cjs');
const sessions = require('../../../../electron/db/sessions.cjs');

type FakeSession = {
    id: number;
    closed: boolean;
    dead: boolean;
};

const original = { ...db.drivers };
let opened: FakeSession[] = [];

beforeEach(() => {
    opened = [];
    db.drivers.postgresql = {
        openSession: async () => {
            const state: FakeSession = {
                id: opened.length + 1,
                closed: false,
                dead: false,
            };
            opened.push(state);
            let hanging: ((error: Error) => void) | null = null;
            return {
                alive: () => !state.dead,
                // 模拟取消请求卡住、语句不停的数据库。
                cancel: () => new Promise(() => {}),
                query: async (sql: string) => {
                    if (sql === 'hang') {
                        return new Promise((_, reject) => (hanging = reject));
                    }
                    if (sql === 'reset') {
                        state.dead = true;
                        const error = new Error('Connection terminated');
                        throw error;
                    }
                    if (sql === 'bad') throw new Error('语法错误');
                    return [{ columns: [], rows: [[state.id]] }];
                },
                command: async () => {},
                close: async () => {
                    state.closed = true;
                    hanging?.(new Error('Connection terminated'));
                },
            };
        },
    };
});

afterEach(async () => {
    await sessions.closeAll();
    Object.assign(db.drivers, original);
});

const connection = { host: 'db', port: 5432, user: 'u', password: 'p' };
const run = (tabId: string, sql: string, patch: object = {}, owner = 1) =>
    sessions.runInTab(
        {
            owner,
            tabId,
            databaseType: 'postgresql',
            connection: { ...connection, ...patch },
        },
        async (session: { query: (sql: string) => Promise<unknown> }) =>
            session.query(sql)
    );

describe('按标签保持会话', () => {
    it('同一标签沿用会话，不同标签各开一个', async () => {
        await run('a', 'select');
        await run('a', 'select');
        await run('b', 'select');
        expect(opened).toHaveLength(2);
        expect(sessions.sessionCount()).toBe(2);
    });

    it('连接设置或密码变了就换新会话并关闭旧的', async () => {
        await run('a', 'select');
        await run('a', 'select', { password: 'q' });
        await run('a', 'select', { readOnly: true });
        expect(opened).toHaveLength(3);
        expect(opened[0].closed).toBe(true);
        expect(opened[1].closed).toBe(true);
        expect(sessions.sessionCount()).toBe(1);
    });

    it('普通错误不影响会话', async () => {
        await expect(run('a', 'bad')).rejects.toThrow('语法错误');
        await run('a', 'select');
        expect(opened).toHaveLength(1);
    });

    it('断开时提示、丢弃会话，下次执行重新连接', async () => {
        await run('a', 'select');
        await expect(run('a', 'reset')).rejects.toMatchObject({
            code: 'DB_DISCONNECTED',
        });
        expect(sessions.sessionCount()).toBe(0);
        await run('a', 'select');
        expect(opened).toHaveLength(2);
    });

    it('会话被服务端断开后静默重连，并标明之前的状态已丢失', async () => {
        await run('a', 'select');
        opened[0].dead = true;
        const flags: boolean[] = [];
        const check = () =>
            sessions.runInTab(
                {
                    owner: 1,
                    tabId: 'a',
                    databaseType: 'postgresql',
                    connection,
                },
                async (session: { reconnected?: boolean }) => {
                    flags.push(!!session.reconnected);
                    session.reconnected = false;
                }
            );
        await check();
        await check();
        expect(flags).toEqual([true, false]);
        expect(opened).toHaveLength(2);
        // 换了连接设置不算断开。
        await run('a', 'select', { password: 'q' });
        await check();
        expect(flags).toEqual([true, false, false]);
    });

    it('同一标签执行中再提交会被拒绝', async () => {
        let release = () => {};
        const first = sessions.runInTab(
            { owner: 1, tabId: 'a', databaseType: 'postgresql', connection },
            () => new Promise<void>((resolve) => (release = resolve))
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
        await expect(run('a', 'select')).rejects.toThrow('该标签正在执行');
        release();
        await first;
        await run('a', 'select');
    });

    it('取消请求卡住、语句不停时按时强制断开，执行随即返回', async () => {
        const hung = run('a', 'hang');
        await new Promise((resolve) => setTimeout(resolve, 0));
        const started = Date.now();
        await expect(sessions.cancelTab(1, 'a', { waitMs: 100 })).resolves.toBe(
            'forced'
        );
        expect(Date.now() - started).toBeLessThan(1000);
        await expect(hung).rejects.toMatchObject({ code: 'DB_DISCONNECTED' });
        expect(opened[0].closed).toBe(true);
        await run('a', 'select');
        expect(opened).toHaveLength(2);
    });

    it('空闲超过 30 分钟释放，关闭标签和窗口时释放', async () => {
        await run('a', 'select');
        await sessions.sweep(Date.now() + 29 * 60 * 1000);
        expect(sessions.sessionCount()).toBe(1);
        await sessions.sweep(Date.now() + 31 * 60 * 1000);
        expect(sessions.sessionCount()).toBe(0);
        expect(opened[0].closed).toBe(true);

        await run('a', 'select', {}, 1);
        await run('b', 'select', {}, 1);
        await run('a', 'select', {}, 2);
        await sessions.closeTab(1, 'a');
        expect(sessions.sessionCount()).toBe(2);
        await sessions.closeOwner(1);
        expect(sessions.sessionCount()).toBe(1);
    });
});
