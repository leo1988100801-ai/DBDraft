// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { serveMcpHttp } = require('../../../../electron/cli/mcp-http.cjs');

const TOKEN = 'test-token-0123456789abcdef';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbdraft-mcp-http-'));
const tokenFile = path.join(dir, 'token');
fs.writeFileSync(tokenFile, `${TOKEN}\n`);

const logs: string[] = [];
let running = 0;
let maxRunning = 0;

const fakeSession = () => ({
    handle: async (message: {
        id?: number;
        method: string;
        params?: { name?: string };
    }) => {
        if (message.id === undefined) return null;
        if (message.method === 'tools/call') {
            running++;
            maxRunning = Math.max(maxRunning, running);
            await new Promise((r) => setTimeout(r, 30));
            running--;
        }
        return {
            jsonrpc: '2.0',
            id: message.id,
            result: { method: message.method },
        };
    },
});

const options = (extra: Record<string, unknown> = {}) => ({
    dir,
    http: { host: '127.0.0.1', port: 0, tokenFile, ...extra },
});

let base = '';
const abort = new AbortController();
let done: Promise<number>;

beforeAll(async () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(((
        chunk: unknown,
        ...rest: unknown[]
    ) => {
        logs.push(String(chunk));
        const cb = rest.find((r) => typeof r === 'function') as
            | (() => void)
            | undefined;
        cb?.();
        return true;
    }) as typeof process.stderr.write);
    await new Promise<void>((resolve) => {
        done = serveMcpHttp({
            options: options(),
            version: '3.1.0-test',
            newSession: fakeSession,
            signal: abort.signal,
            onListening: (port: number) => {
                base = `http://127.0.0.1:${port}`;
                resolve();
            },
        });
    });
});

afterAll(async () => {
    abort.abort();
    expect(await done).toBe(0);
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
});

const auth = { Authorization: `Bearer ${TOKEN}` };
const post = (
    body: unknown,
    headers: Record<string, string> = {},
    raw?: string
) =>
    fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...headers,
        },
        body: raw ?? JSON.stringify(body),
    });
let seq = 0;
const rpc = (method: string, params?: unknown) => ({
    jsonrpc: '2.0',
    id: ++seq,
    method,
    ...(params ? { params } : {}),
});
const initialize = async () => {
    const res = await post(rpc('initialize', {}), auth);
    expect(res.status).toBe(200);
    const id = res.headers.get('mcp-session-id');
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    return id as string;
};

describe('dbdraft mcp --http', () => {
    it('令牌：没设置或太短拒绝启动', () => {
        const saved = process.env.DBDRAFT_MCP_TOKEN;
        delete process.env.DBDRAFT_MCP_TOKEN;
        delete process.env.DBDRAFT_MCP_TOKEN_FILE;
        try {
            const start = (http: Record<string, unknown>) =>
                serveMcpHttp({
                    options: {
                        dir,
                        http: { host: '127.0.0.1', port: 0, ...http },
                    },
                    newSession: fakeSession,
                });
            expect(() => start({})).toThrow(/必须设置访问令牌/);
            const short = path.join(dir, 'short');
            fs.writeFileSync(short, 'abc');
            expect(() => start({ tokenFile: short })).toThrow(/至少 16 个字符/);
            expect(() => start({ tokenFile: path.join(dir, '没有') })).toThrow(
                /读不到令牌文件/
            );
            process.env.DBDRAFT_MCP_TOKEN_FILE = short;
            expect(() => start({})).toThrow(/至少 16 个字符/);
        } finally {
            delete process.env.DBDRAFT_MCP_TOKEN_FILE;
            if (saved !== undefined) process.env.DBDRAFT_MCP_TOKEN = saved;
        }
    });

    it('健康检查不要令牌；其他请求没有令牌或令牌不对返回 401', async () => {
        const health = await fetch(`${base}/healthz`);
        expect(health.status).toBe(200);
        expect(await health.json()).toEqual({
            status: 'ok',
            version: '3.1.0-test',
        });
        const none = await post(rpc('initialize'));
        expect(none.status).toBe(401);
        expect(none.headers.get('www-authenticate')).toBe('Bearer');
        const wrong = await post(rpc('initialize'), {
            Authorization: `Bearer ${TOKEN}x`,
        });
        expect(wrong.status).toBe(401);
        const basic = await post(rpc('initialize'), {
            Authorization: `Basic ${TOKEN}`,
        });
        expect(basic.status).toBe(401);
    });

    it('拒绝浏览器请求和其他地址、方法', async () => {
        expect(
            (
                await post(rpc('initialize'), {
                    ...auth,
                    Origin: 'https://evil.example',
                })
            ).status
        ).toBe(403);
        expect((await fetch(`${base}/other`, { headers: auth })).status).toBe(
            404
        );
        const get = await fetch(`${base}/mcp`, { headers: auth });
        expect(get.status).toBe(405);
        expect(get.headers.get('allow')).toBe('POST, DELETE');
    });

    it('会话：initialize 发会话号，之后要带上；DELETE 结束会话', async () => {
        const id = await initialize();
        const list = await post(rpc('tools/list'), {
            ...auth,
            'Mcp-Session-Id': id,
        });
        expect(list.status).toBe(200);
        expect(list.headers.get('content-type')).toMatch(/application\/json/);
        expect(await list.json()).toMatchObject({
            result: { method: 'tools/list' },
        });
        const note = await post(
            { jsonrpc: '2.0', method: 'notifications/initialized' },
            { ...auth, 'Mcp-Session-Id': id }
        );
        expect(note.status).toBe(202);
        expect(await note.text()).toBe('');
        expect((await post(rpc('tools/list'), auth)).status).toBe(400);
        const unknown = await post(rpc('tools/list'), {
            ...auth,
            'Mcp-Session-Id': 'nope',
        });
        expect(unknown.status).toBe(404);
        const del = await fetch(`${base}/mcp`, {
            method: 'DELETE',
            headers: { ...auth, 'Mcp-Session-Id': id },
        });
        expect(del.status).toBe(204);
        expect(
            (await post(rpc('tools/list'), { ...auth, 'Mcp-Session-Id': id }))
                .status
        ).toBe(404);
    });

    it('消息格式：不是 JSON、批量消息、超过 1 MB 都拒绝', async () => {
        const bad = await post(undefined, auth, '{');
        expect(bad.status).toBe(400);
        expect(await bad.json()).toMatchObject({ error: { code: -32700 } });
        expect((await post([rpc('ping')], auth)).status).toBe(400);
        const big = await post(undefined, auth, 'x'.repeat(1024 * 1024 + 1));
        expect(big.status).toBe(413);
    });

    it('不同会话的工具调用排队执行', async () => {
        const [a, b] = [await initialize(), await initialize()];
        maxRunning = 0;
        const results = await Promise.all(
            [a, b, a, b].map((id) =>
                post(rpc('tools/call', { name: 'run_query' }), {
                    ...auth,
                    'Mcp-Session-Id': id,
                })
            )
        );
        expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
        expect(maxRunning).toBe(1);
    });

    it('访问日志不含令牌', () => {
        const text = logs.join('');
        expect(text).toContain('已启动');
        expect(text).toMatch(/POST \/mcp 401/);
        expect(text).not.toContain(TOKEN);
    });
});
