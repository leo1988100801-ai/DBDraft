import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const db = require('../../../../electron/db/index.cjs');
const sessions = require('../../../../electron/db/sessions.cjs');
const query = require('../../../../electron/db/query.cjs');
const { executeWrite } = require('../../../../electron/db/write-exec.cjs');
const execLog = require('../../../../electron/exec-log.cjs');

type Entry = {
    id: string;
    at: number;
    source: string;
    action: string;
    projectId?: string;
    connectionId?: string;
    connectionName?: string;
    sql?: string;
    ok: boolean;
    rows?: number;
    error?: string;
    reason?: string;
    tx?: { id?: string; state: string };
};

let dir: string;
const list = (filter: object = {}) =>
    execLog.listLog(filter) as {
        entries: Entry[];
        more: boolean;
        projects: { id: string; name: string }[];
        connections: { id: string; name: string }[];
    };

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbdraft-exec-log-'));
    process.env.DBDRAFT_EXEC_LOG_DIR = dir;
});

afterEach(() => {
    delete process.env.DBDRAFT_EXEC_LOG_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('执行日志的存取', () => {
    it('按天一个文件追加，倒序读出；只记认识的字段，长语句截断', () => {
        const day = new Date(2026, 11, 16, 10).getTime();
        execLog.appendLog({
            at: day,
            source: 'cli',
            action: 'query',
            projectId: 'p1',
            projectName: '权限',
            connectionId: 'c1',
            connectionName: '测试库',
            sql: 'select 1',
            ms: 12,
            returned: 3,
            rowsData: [[1]],
        });
        execLog.appendLog({
            at: day + 1000,
            source: 'nobody',
            sql: 'x'.repeat(30000),
        });
        expect(fs.readdirSync(dir)).toEqual(['2026-12-16.jsonl']);
        const { entries } = list();
        expect(entries.map((e) => e.source)).toEqual(['user', 'cli']);
        expect(entries[0].sql).toHaveLength(20000);
        expect(entries[1]).toMatchObject({
            source: 'cli',
            projectName: '权限',
            connectionName: '测试库',
            ms: 12,
            returned: 3,
            ok: true,
        });
        expect(entries[1]).not.toHaveProperty('rowsData');
    });

    it('按项目、连接、发起方和语句筛选；列出出现过的项目和连接；分页', () => {
        const base = Date.now() - 10000;
        const add = (i: number, extra: object) =>
            execLog.appendLog({ at: base + i, sql: `select ${i}`, ...extra });
        add(1, { source: 'user', projectId: 'p1', connectionId: 'c1' });
        add(2, { source: 'ai', projectId: 'p1', connectionId: 'c2' });
        add(3, { source: 'cli', projectId: 'p2', connectionId: 'c3' });
        add(4, { source: 'mcp', projectId: 'p2', connectionId: 'c3' });
        expect(list({ projectId: 'p1' }).entries).toHaveLength(2);
        expect(list({ connectionId: 'c3' }).entries).toHaveLength(2);
        expect(list({ source: 'ai' }).entries[0].sql).toBe('select 2');
        expect(list({ search: 'SELECT 4' }).entries).toHaveLength(1);
        expect(
            list()
                .projects.map((p) => p.id)
                .sort()
        ).toEqual(['p1', 'p2']);
        expect(
            list({ projectId: 'p1' })
                .connections.map((c) => c.id)
                .sort()
        ).toEqual(['c1', 'c2']);

        const first = list({ limit: 3 });
        expect(first.entries.map((e) => e.sql)).toEqual([
            'select 4',
            'select 3',
            'select 2',
        ]);
        expect(first.more).toBe(true);
        const next = list({ limit: 3, before: first.entries[2].at });
        const seen = new Set(first.entries.map((e) => e.id));
        expect(
            next.entries.filter((e) => !seen.has(e.id)).map((e) => e.sql)
        ).toEqual(['select 1']);
        expect(next.more).toBe(false);
    });

    it('删掉 90 天以前的日志文件', () => {
        const now = new Date(2026, 11, 16, 12).getTime();
        const day = 24 * 60 * 60 * 1000;
        for (const ago of [0, 89, 90, 91, 200]) {
            execLog.appendLog({ at: now - ago * day, sql: `select ${ago}` });
        }
        fs.writeFileSync(path.join(dir, 'other.txt'), '');
        execLog.pruneLog(now);
        expect(fs.readdirSync(dir).sort()).toEqual([
            '2026-09-17.jsonl',
            '2026-09-18.jsonl',
            '2026-12-16.jsonl',
            'other.txt',
        ]);
    });

    it('写不进去时不影响执行', () => {
        process.env.DBDRAFT_EXEC_LOG_DIR = path.join(dir, 'file');
        fs.writeFileSync(path.join(dir, 'file'), '');
        expect(execLog.appendLog({ sql: 'select 1' })).toBeNull();
        expect(list().entries).toEqual([]);
    });
});

// 假驱动：按 BEGIN / COMMIT / ROLLBACK 维护事务状态，语句里有 bad 时报错。
const original = { ...db.drivers };
const fakeDriver = {
    openSession: async () => {
        const session = { tx: false, failed: false, alive: true };
        const mark = (sql: string) => {
            if (/^\s*(begin|start transaction)/i.test(sql)) session.tx = true;
            if (/^\s*(commit|rollback)\s*$/i.test(sql)) {
                session.tx = false;
                session.failed = false;
            }
        };
        return {
            alive: () => session.alive,
            close: async () => {
                session.alive = false;
            },
            inTransaction: async () => session.tx,
            transactionFailed: () => session.failed,
            command: async (sql: string) => mark(sql),
            openCursor: async (sql: string) => {
                if (sql.includes('bad')) {
                    if (session.tx) session.failed = true;
                    throw new Error('语法错误');
                }
                mark(sql);
                return {
                    columns: sql.startsWith('select') ? [{ name: 'a' }] : [],
                    affectedRows: sql.startsWith('select') ? undefined : 2,
                    read: async () => ({ rows: [[42]], done: true }),
                    close: async () => {},
                };
            },
        };
    },
};

describe('执行时记日志', () => {
    beforeEach(() => {
        db.drivers.postgresql = fakeDriver;
    });
    afterEach(async () => {
        await sessions.closeAll();
        Object.assign(db.drivers, original);
    });

    const log = {
        source: 'user',
        projectId: 'p1',
        projectName: '权限',
        connectionId: 'c1',
        connectionName: '测试库',
    };
    const tab = {
        owner: 1,
        tabId: 'q',
        databaseType: 'postgresql',
        connection: { host: 'db' },
    };
    const exec = (sql: string, manualCommit = false) =>
        query.executeQuery({ ...tab, sql, manualCommit, log });

    it('每条语句一条记录：发起方、连接、语句、影响行数，不含查询结果', async () => {
        await exec('select a from t;\nupdate t set a = 1');
        const { entries } = list();
        expect(entries).toHaveLength(2);
        expect(entries[1]).toMatchObject({
            source: 'user',
            action: 'query',
            projectId: 'p1',
            connectionName: '测试库',
            sql: 'select a from t',
            ok: true,
            tx: { state: 'auto' },
        });
        expect(entries[0]).toMatchObject({
            sql: 'update t set a = 1',
            rows: 2,
            tx: { state: 'auto' },
        });
        for (const entry of entries) {
            expect(Object.values(entry)).not.toContain(42);
            expect(entry).not.toHaveProperty('columns');
        }
    });

    it('出错的语句记为失败；没执行就被拒绝的也记一条', async () => {
        await exec('select bad');
        await expect(
            query.executeQuery({
                ...tab,
                connection: { host: 'db', readOnly: true },
                sql: 'delete from t',
                log,
            })
        ).rejects.toThrow();
        const { entries } = list();
        expect(entries.map((e) => [e.sql, e.ok])).toEqual([
            ['delete from t', false],
            ['select bad', false],
        ]);
        expect(entries[1].error).toBe('语法错误');
    });

    it('手动提交：事务里的语句在提交后显示已提交，回滚后显示已回滚', async () => {
        await exec('insert into t values (1)', true);
        await exec('update t set a = 2', true);
        expect(list().entries.map((e) => e.tx?.state)).toEqual([
            'open',
            'open',
        ]);
        await query.endTransaction({ owner: 1, tabId: 'q', action: 'commit' });
        let entries = list().entries;
        expect(entries[0]).toMatchObject({
            action: 'commit',
            sql: 'COMMIT',
            source: 'user',
            connectionName: '测试库',
            tx: { state: 'committed' },
        });
        expect(entries.map((e) => e.tx?.state)).toEqual([
            'committed',
            'committed',
            'committed',
        ]);
        expect(new Set(entries.map((e) => e.tx?.id)).size).toBe(1);

        await exec('delete from t', true);
        await query.endTransaction({
            owner: 1,
            tabId: 'q',
            action: 'rollback',
        });
        entries = list().entries;
        expect(entries.slice(0, 2).map((e) => [e.action, e.tx?.state])).toEqual(
            [
                ['rollback', 'rolledBack'],
                ['query', 'rolledBack'],
            ]
        );
        expect(entries[2].tx?.state).toBe('committed');
    });

    it('手写的 COMMIT、ROLLBACK 和出错后的 COMMIT（数据库实际回滚）', async () => {
        await exec('insert into t values (1);\ncommit', true);
        expect(list().entries.map((e) => e.tx?.state)).toEqual([
            'committed',
            'committed',
        ]);
        await exec('insert into t values (2);\ninsert bad', true);
        await exec('commit', true);
        expect(
            list()
                .entries.slice(0, 3)
                .map((e) => e.tx?.state)
        ).toEqual(['rolledBack', 'rolledBack', 'rolledBack']);
    });

    it('事务没结束标签就关了：记一条回滚和原因', async () => {
        await exec('insert into t values (1)', true);
        await sessions.closeTab(1, 'q');
        const { entries } = list();
        expect(entries[0]).toMatchObject({
            action: 'rollback',
            tx: { state: 'rolledBack' },
        });
        expect(entries[0].reason).toContain('标签关闭');
        expect(entries[1].tx?.state).toBe('rolledBack');
    });

    it('写入执行器：事务组的语句带组的最终状态，发起方按调用方', async () => {
        const write = (sql: string) =>
            executeWrite({
                owner: 1,
                tabId: 'w',
                databaseType: 'postgresql',
                connection: { host: 'db' },
                guard: { env: 'test' },
                confirm: {},
                sql,
                log: { ...log, source: 'ai' },
            });
        await write(
            'insert into t values (1);\nupdate t set a = 1 where b = 1'
        );
        await write('insert into t values (2);\nupdate bad where b = 1');
        const { entries } = list();
        expect(
            entries.map((e) => [e.source, e.action, e.sql, e.ok, e.tx?.state])
        ).toEqual([
            ['ai', 'write', 'update bad where b = 1', false, 'rolledBack'],
            ['ai', 'write', 'insert into t values (2)', true, 'rolledBack'],
            [
                'ai',
                'write',
                'update t set a = 1 where b = 1',
                true,
                'committed',
            ],
            ['ai', 'write', 'insert into t values (1)', true, 'committed'],
        ]);
        expect(entries[3].rows).toBe(2);
    });

    it('不传日志信息的内部执行不记', async () => {
        await query.executeQuery({ ...tab, sql: 'select 1' });
        expect(list().entries).toEqual([]);
    });
});

describe('界面传来的日志信息', () => {
    it('项目和环境取界面传的，连接标识、名称和数据库取连接本身', () => {
        expect(
            execLog.logContext(
                {
                    projectId: 'p1',
                    projectName: '权限',
                    env: 'prod',
                    connectionId: 'fake',
                    extra: 'x',
                },
                {
                    name: '交易库',
                    database: 'risk',
                    ref: { scope: 'project-p1', id: 'c9' },
                }
            )
        ).toEqual({
            projectId: 'p1',
            projectName: '权限',
            env: 'prod',
            connectionId: 'c9',
            connectionName: '交易库',
            database: 'risk',
        });
    });
});
