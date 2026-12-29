// dbdraft mcp --http：按 MCP 标准的 Streamable HTTP 方式提供服务（只用 POST 返回 JSON，不用 SSE）。
// 每个请求都要带访问令牌；拒绝浏览器发来的请求（带 Origin 头），防止网页借用户的浏览器访问。
// 各会话的工具调用排队执行：同一时间只有一条查询，取消时不会停错。
const http = require('node:http');
const fs = require('node:fs');
const { createHash, randomUUID, timingSafeEqual } = require('node:crypto');
const { write, cancelRunning } = require('./cli-host.cjs');

const MAX_BODY = 1024 * 1024;
const SESSION_IDLE_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 100;
const MIN_TOKEN = 16;

const withExit = (message, code) => Object.assign(new Error(message), { code });

// 令牌来源：--token-file，其次环境变量 DBDRAFT_MCP_TOKEN_FILE（容器的 secret 文件），最后 DBDRAFT_MCP_TOKEN。
function readToken(tokenFile) {
    const file = tokenFile || process.env.DBDRAFT_MCP_TOKEN_FILE;
    let token;
    if (file) {
        try {
            token = fs.readFileSync(file, 'utf8').split(/\r?\n/)[0].trim();
        } catch (error) {
            throw withExit(`读不到令牌文件 ${file}：${error.message}`, 2);
        }
        const stat = fs.statSync(file);
        if (
            process.platform !== 'win32' &&
            stat.uid === process.getuid() &&
            stat.mode & 0o077
        ) {
            process.stderr.write(
                `提示：令牌文件 ${file} 其他用户也能读，建议 chmod 600\n`
            );
        }
    } else {
        token = (process.env.DBDRAFT_MCP_TOKEN ?? '').trim();
    }
    if (!token) {
        throw withExit(
            'HTTP 方式必须设置访问令牌：环境变量 DBDRAFT_MCP_TOKEN，或 --token-file <文件>（容器里也可以用 DBDRAFT_MCP_TOKEN_FILE）',
            2
        );
    }
    if (token.length < MIN_TOKEN) {
        throw withExit(
            `访问令牌至少 ${MIN_TOKEN} 个字符，可以用 openssl rand -hex 32 生成`,
            2
        );
    }
    return token;
}

const digest = (text) => createHash('sha256').update(String(text)).digest();

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

/**
 * 启动 HTTP 服务，收到 SIGINT、SIGTERM（或 signal 中止）时停止；返回退出码。
 * newSession() 返回 MCP 会话（core.startMcp 的结果）；onListening 收到实际监听的端口。
 */
function serveMcpHttp({ options, newSession, version, signal, onListening }) {
    const { host, port, tokenFile } = options.http;
    const expected = digest(readToken(tokenFile));
    const authorized = (req) => {
        const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
        return !!match && timingSafeEqual(digest(match[1].trim()), expected);
    };

    const sessions = new Map();
    let queue = Promise.resolve();
    const serial = (fn) => {
        const job = queue.then(fn);
        queue = job.catch(() => undefined);
        return job;
    };

    const sweep = setInterval(() => {
        const now = Date.now();
        for (const [id, s] of sessions) {
            if (now - s.lastUsed > SESSION_IDLE_MS) sessions.delete(id);
        }
    }, 60 * 1000);
    sweep.unref();

    const log = (req, status, started, sessionId) =>
        process.stderr.write(
            `${new Date().toISOString()} ${req.method} ${req.url} ${status} ${Date.now() - started}ms${sessionId ? ` ${sessionId.slice(0, 8)}` : ''}\n`
        );

    const send = (res, status, body, headers = {}) => {
        const data =
            body === undefined
                ? ''
                : typeof body === 'string'
                  ? body
                  : JSON.stringify(body);
        res.writeHead(status, {
            ...(data
                ? {
                      'Content-Type':
                          typeof body === 'string'
                              ? 'text/plain; charset=utf-8'
                              : 'application/json; charset=utf-8',
                  }
                : {}),
            'Cache-Control': 'no-store',
            ...headers,
        });
        res.end(data);
    };

    const rpcError = (code, message, id = null) => ({
        jsonrpc: '2.0',
        id,
        error: { code, message },
    });

    const readBody = (req) =>
        new Promise((resolve, reject) => {
            // 超出上限后继续读完但不保存，读完再回 413，客户端能收到回复。
            const chunks = [];
            let size = 0;
            req.on('data', (chunk) => {
                size += chunk.length;
                if (size <= MAX_BODY) chunks.push(chunk);
            });
            req.on('end', () =>
                size > MAX_BODY
                    ? reject(
                          Object.assign(new Error('请求太大'), { status: 413 })
                      )
                    : resolve(Buffer.concat(chunks).toString('utf8'))
            );
            req.on('error', reject);
        });

    async function handle(req, res) {
        const started = Date.now();
        const path = (req.url ?? '').split('?')[0];
        if (path === '/healthz' && req.method === 'GET') {
            send(res, 200, { status: 'ok', version });
            return;
        }
        if (path !== '/mcp') {
            send(res, 404, '找不到这个地址，MCP 服务在 /mcp');
            log(req, 404, started);
            return;
        }
        if (req.headers.origin) {
            send(res, 403, '不接受浏览器发来的请求');
            log(req, 403, started);
            return;
        }
        if (!authorized(req)) {
            send(res, 401, '缺少访问令牌或令牌不对', {
                'WWW-Authenticate': 'Bearer',
            });
            log(req, 401, started);
            return;
        }
        const sessionId = req.headers['mcp-session-id'];
        if (req.method === 'DELETE') {
            const existed = sessions.delete(sessionId);
            send(res, existed ? 204 : 404);
            log(req, existed ? 204 : 404, started, sessionId);
            return;
        }
        if (req.method !== 'POST') {
            send(res, 405, '只支持 POST 和 DELETE', { Allow: 'POST, DELETE' });
            log(req, 405, started);
            return;
        }
        let message;
        try {
            message = JSON.parse(await readBody(req));
        } catch (error) {
            const status = error?.status ?? 400;
            send(
                res,
                status,
                status === 413
                    ? rpcError(-32600, '请求太大')
                    : rpcError(-32700, '消息不是合法的 JSON')
            );
            log(req, status, started);
            return;
        }
        if (Array.isArray(message) || !message || typeof message !== 'object') {
            send(res, 400, rpcError(-32600, '一次只能发一条 JSON-RPC 消息'));
            log(req, 400, started);
            return;
        }
        // 客户端对服务端请求的回复：本服务不发请求，直接确认。
        if (typeof message.method !== 'string') {
            send(res, 202);
            log(req, 202, started, sessionId);
            return;
        }
        let entry;
        const headers = {};
        if (message.method === 'initialize') {
            const id = randomUUID();
            entry = { session: newSession(), lastUsed: Date.now() };
            if (sessions.size >= MAX_SESSIONS) {
                const oldest = [...sessions.entries()].sort(
                    (a, b) => a[1].lastUsed - b[1].lastUsed
                )[0];
                sessions.delete(oldest[0]);
            }
            sessions.set(id, entry);
            headers['Mcp-Session-Id'] = id;
        } else {
            if (!sessionId) {
                send(
                    res,
                    400,
                    rpcError(
                        -32600,
                        '缺少 Mcp-Session-Id，请先 initialize',
                        message.id ?? null
                    )
                );
                log(req, 400, started);
                return;
            }
            entry = sessions.get(sessionId);
            if (!entry) {
                send(
                    res,
                    404,
                    rpcError(
                        -32001,
                        '会话已过期，请重新 initialize',
                        message.id ?? null
                    )
                );
                log(req, 404, started, sessionId);
                return;
            }
            entry.lastUsed = Date.now();
        }
        const run = () => entry.session.handle(message);
        const reply = await (message.method === 'tools/call'
            ? serial(run)
            : run());
        if (!reply) {
            send(res, 202, undefined, headers);
            log(req, 202, started, sessionId);
            return;
        }
        send(res, 200, reply, headers);
        log(req, 200, started, sessionId ?? headers['Mcp-Session-Id']);
    }

    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            handle(req, res).catch((error) => {
                if (!res.headersSent) {
                    send(
                        res,
                        500,
                        rpcError(-32603, error?.message ?? '服务出错')
                    );
                } else {
                    res.end();
                }
            });
        });
        server.requestTimeout = 0;
        server.on('error', async (error) => {
            await write(
                process.stderr,
                `错误：HTTP 服务启动失败（${host}:${port}）：${error.message}\n`
            );
            finish(1);
        });
        server.listen(port, host, async () => {
            const actual = server.address().port;
            const shown = host.includes(':') ? `[${host}]` : host;
            await write(
                process.stderr,
                `DBDraft MCP（HTTP）已启动：http://${shown}:${actual}/mcp，开放目录 ${options.dir}\n`
            );
            if (!LOOPBACK.has(host)) {
                await write(
                    process.stderr,
                    `注意：正在监听 ${host}，其他机器也能访问。请只经 Nginx 等反向代理加 HTTPS 对外提供，不要直接暴露这个端口。\n`
                );
            }
            onListening?.(actual);
        });
        let stopping = false;
        const finish = (code) => {
            process.off('SIGINT', stop);
            process.off('SIGTERM', stop);
            clearInterval(sweep);
            sessions.clear();
            resolve(code);
        };
        function stop() {
            if (stopping) process.exit(130);
            stopping = true;
            process.stderr.write('正在停止 MCP 服务……\n');
            cancelRunning().catch(() => {});
            server.close(() => finish(0));
            server.closeAllConnections?.();
            setTimeout(() => finish(0), 5000).unref();
        }
        process.on('SIGINT', stop);
        process.on('SIGTERM', stop);
        signal?.addEventListener('abort', stop, { once: true });
    });
}

module.exports = { serveMcpHttp, readToken };
