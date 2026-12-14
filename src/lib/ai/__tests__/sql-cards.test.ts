import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseType } from '@/lib/domain/database-type';

const bridge = vi.hoisted(() => ({
    check: vi.fn(),
    run: vi.fn(),
    write: vi.fn(),
    cancel: vi.fn(),
}));
const conn = vi.hoisted(() => ({
    profile: {
        id: 'c1',
        name: '测试库',
        host: 'h',
        database: 'risk',
        env: 'test',
        readOnly: false,
    },
    options: { sampleRows: 0, excludeColumns: [], autoRun: false },
}));

vi.mock('@/lib/desktop/desktop-bridge', () => ({
    desktopBridge: { aiQuery: bridge },
}));
vi.mock('@/lib/ai/db-tools', () => ({
    findAiConnection: vi.fn(async (_type: unknown, name: unknown) =>
        name === conn.profile.name
            ? conn
            : { error: `没有名为「${name}」的可用连接` }
    ),
    aiQueryTarget: () => ({ target: true }),
}));
vi.mock('@/lib/desktop/connection-profiles', () => ({
    loadProfiles: () => [conn.profile],
    cleanIpcError: (e: unknown) => (e as Error).message,
}));
vi.mock('@/lib/desktop/password-prompt', () => ({
    isAuthFailure: (m?: string) => !!m?.startsWith('用户名或密码错误'),
    withPassword: async (
        _t: unknown,
        _p: unknown,
        run: () => Promise<string | undefined>
    ) => {
        await run();
    },
}));

import {
    abortSqlQueries,
    cancelSqlCard,
    executeSqlQuery,
    executeSqlWrite,
    proposeSql,
    rejectSqlQuery,
    requestSqlQuery,
    writeFailure,
} from '../sql-cards';
import { getChat, resetChat, type SqlCardItem } from '../ai-chat-store';
import { withoutResultRows } from '../chat-history';

const KEY = 'p1';
const PG = DatabaseType.POSTGRESQL;
const cards = () =>
    getChat(KEY).items.filter((i): i is SqlCardItem => i.kind === 'sql-card');
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
    resetChat(KEY);
    Object.values(bridge).forEach((f) => f.mockReset());
    bridge.check.mockResolvedValue({ ok: true });
    conn.options.autoRun = false;
});

describe('AI 的查询卡片', () => {
    it('检查不通过时直接把原因交回模型，不出卡片', async () => {
        bridge.check.mockRejectedValue(new Error('这条语句没有通过只读检查'));
        const result = await requestSqlQuery(KEY, PG, {
            connection: '测试库',
            sql: 'delete from t',
        });
        expect(result).toEqual({
            text: '这条语句没有通过只读检查',
            isError: true,
        });
        expect(cards()).toHaveLength(0);
    });

    it('没有允许 AI 使用的连接不出卡片', async () => {
        const result = await requestSqlQuery(KEY, PG, {
            connection: '生产库',
            sql: 'select 1',
        });
        expect(result.isError).toBe(true);
        expect(cards()).toHaveLength(0);
    });

    it('等用户点执行后把发给模型的内容交回，卡片显示结果', async () => {
        bridge.run.mockResolvedValue({
            columns: [{ name: 'n' }],
            rows: [[3]],
            fetched: 1,
            more: false,
            ms: 5,
            modelText: '{"columns":["n"],"rowCount":1}',
            sentData: false,
        });
        const pending = requestSqlQuery(KEY, PG, {
            connection: '测试库',
            sql: 'select count(*) as n from member',
            summary: '上个月新增会员数',
        });
        await flush();
        const [card] = cards();
        expect(card).toMatchObject({
            status: 'confirm',
            mode: 'read',
            connectionName: '测试库',
            env: 'test',
            database: 'risk',
            summary: '上个月新增会员数',
        });
        expect(bridge.run).not.toHaveBeenCalled();
        await executeSqlQuery(KEY, PG, card.id);
        expect(await pending).toEqual({
            text: '{"columns":["n"],"rowCount":1}',
            isError: false,
        });
        expect(cards()[0]).toMatchObject({
            status: 'done',
            sentData: false,
            result: { rows: [[3]], fetched: 1 },
        });
    });

    it('语句报错时把错误交给模型，状态为执行出错', async () => {
        bridge.run.mockResolvedValue({
            error: 'column "nme" does not exist',
            ms: 2,
            modelText: '{"error":"column \\"nme\\" does not exist"}',
            sentData: false,
        });
        const pending = requestSqlQuery(KEY, PG, {
            connection: '测试库',
            sql: 'select nme from member',
        });
        await flush();
        await executeSqlQuery(KEY, PG, cards()[0].id);
        expect((await pending).isError).toBe(true);
        expect(cards()[0].status).toBe('failed');
    });

    it('执行中被用户取消时不当作语句出错', async () => {
        let finish: (value: unknown) => void = () => {};
        bridge.run.mockReturnValue(new Promise((r) => (finish = r)));
        bridge.cancel.mockResolvedValue(undefined);
        const pending = requestSqlQuery(KEY, PG, {
            connection: '测试库',
            sql: 'select pg_sleep(8)',
        });
        await flush();
        const id = cards()[0].id;
        const running = executeSqlQuery(KEY, PG, id);
        await flush();
        await cancelSqlCard(id);
        expect(bridge.cancel).toHaveBeenCalledWith({ cardId: id });
        finish({
            error: '查询已取消',
            ms: 1000,
            modelText: '{"error":"查询已取消"}',
            sentData: false,
        });
        await running;
        const result = await pending;
        expect(result.isError).toBeUndefined();
        expect(result.text).toContain('用户取消了这条查询');
        expect(cards()[0]).toMatchObject({
            status: 'cancelled',
            sentData: false,
        });
    });

    it('用户拒绝时告诉模型不要重复提交', async () => {
        const pending = requestSqlQuery(KEY, PG, {
            connection: '测试库',
            sql: 'select 1',
        });
        await flush();
        rejectSqlQuery(KEY, cards()[0].id);
        expect((await pending).text).toContain('拒绝');
        expect(cards()[0].status).toBe('rejected');
        expect(bridge.run).not.toHaveBeenCalled();
    });

    it('对话结束后，还在等确认的卡片不再执行', async () => {
        const pending = requestSqlQuery(KEY, PG, {
            connection: '测试库',
            sql: 'select 1',
        });
        await flush();
        abortSqlQueries(KEY);
        expect((await pending).text).toBe('对话已结束');
        expect(cards()[0].status).toBe('cancelled');
        await executeSqlQuery(KEY, PG, cards()[0].id);
        expect(bridge.run).not.toHaveBeenCalled();
    });

    it('连接开启了自动执行时不等确认', async () => {
        conn.options.autoRun = true;
        bridge.run.mockResolvedValue({
            columns: [],
            rows: [],
            fetched: 0,
            modelText: '{}',
            sentData: false,
        });
        const result = await requestSqlQuery(KEY, PG, {
            connection: '测试库',
            sql: 'select 1',
        });
        expect(result.isError).toBe(false);
        expect(cards()[0]).toMatchObject({ status: 'done', auto: true });
    });
});

describe('AI 的写入卡片', () => {
    it('只出卡片，不等结果；确认后才执行', async () => {
        const result = await proposeSql(KEY, PG, {
            connection: '测试库',
            sql: 'delete from t where id = 1',
            summary: '删除测试账号',
        });
        expect(result.isError).toBeUndefined();
        expect(bridge.check).toHaveBeenCalledWith(
            expect.objectContaining({ mode: 'write' })
        );
        expect(cards()[0]).toMatchObject({ mode: 'write', status: 'confirm' });
        expect(bridge.write).not.toHaveBeenCalled();
        bridge.write.mockResolvedValue({
            statementCount: 1,
            results: [
                { statement: 'delete from t where id = 1', affectedRows: 1 },
            ],
        });
        await executeSqlWrite(KEY, PG, cards()[0].id);
        expect(cards()[0]).toMatchObject({
            status: 'done',
            writeResults: [{ affectedRows: 1 }],
        });
    });

    it('生产连接或只读连接的写语句不出卡片', async () => {
        bridge.check.mockRejectedValue(
            new Error('生产连接只读，AI 生成的写语句不能执行')
        );
        const result = await proposeSql(KEY, PG, {
            connection: '测试库',
            sql: 'delete from t',
        });
        expect(result).toEqual({
            text: '生产连接只读，AI 生成的写语句不能执行',
            isError: true,
        });
        expect(cards()).toHaveLength(0);
    });

    it('出错时说明哪些语句已经生效', () => {
        expect(writeFailure(0, 1)).toBe('第 1 条语句出错');
        expect(writeFailure(1, 3)).toBe(
            '第 2 条语句出错，前 1 条已经生效，后面的没有执行'
        );
    });
});

describe('对话记录', () => {
    it('不保存查询结果的行', () => {
        const item: SqlCardItem = {
            kind: 'sql-card',
            id: 'x',
            mode: 'read',
            connectionId: 'c1',
            connectionName: '测试库',
            env: 'test',
            sql: 'select 1',
            summary: '查询',
            status: 'done',
            result: { columns: [{ name: 'n' }], rows: [[1]], fetched: 1 },
            modelText: '{}',
        };
        const saved = withoutResultRows(item) as SqlCardItem;
        expect(saved.result?.rows).toBeUndefined();
        expect(saved.result?.fetched).toBe(1);
        expect(saved.rowsDropped).toBe(true);
        expect(item.result?.rows).toEqual([[1]]);
    });
});
