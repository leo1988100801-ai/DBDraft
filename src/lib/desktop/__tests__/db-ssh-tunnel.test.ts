import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { toProjectConnection } from '@/lib/desktop/project/project-file';

const require = createRequire(import.meta.url);
const { Server, utils } = require('ssh2');
const tunnel = require('../../../../electron/db/ssh-tunnel.cjs');
const {
    grantStillValid,
} = require('../../../../electron/connection-guard.cjs');
const { drivers } = require('../../../../electron/db/index.cjs');
const sessions = require('../../../../electron/db/sessions.cjs');

const PASSWORD = 'jump-pass';
const PASSPHRASE = 'key-pass';
const SILENT_HOST = '10.255.255.1';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbdraft-ssh-'));
const knownHosts = path.join(dir, 'known-hosts.json');
const clientKey = utils.generateKeyPairSync('ed25519', {
    passphrase: PASSPHRASE,
    cipher: 'aes256-cbc',
});
const clientPublic = utils.parseKey(clientKey.public);
const keyFile = path.join(dir, 'id_ed25519');
fs.writeFileSync(keyFile, clientKey.private);

interface Started {
    port: number;
    close: () => Promise<void>;
    forwards: string[];
}

// 进程内的 SSH 服务端：用户 tester 可以用密码或私钥登录，按请求转发到目标地址。
function startSshServer(hostKey = utils.generateKeyPairSync('ed25519')) {
    const forwards: string[] = [];
    const clients = new Set<{ end: () => void }>();
    const server = new Server(
        { hostKeys: [hostKey.private] },
        (client: {
            on: (event: string, listener: (...args: never[]) => void) => void;
            end: () => void;
        }) => {
            clients.add(client);
            client.on('error', () => {});
            client.on('close', () => clients.delete(client));
            client.on(
                'authentication',
                (ctx: {
                    method: string;
                    username: string;
                    password?: string;
                    key?: { algo: string; data: Buffer };
                    signature?: Buffer;
                    blob?: Buffer;
                    hashAlgo?: string;
                    accept: () => void;
                    reject: (methods?: string[]) => void;
                }) => {
                    if (ctx.username !== 'tester') return ctx.reject();
                    if (ctx.method === 'password') {
                        return ctx.password === PASSWORD
                            ? ctx.accept()
                            : ctx.reject();
                    }
                    if (
                        ctx.method === 'publickey' &&
                        ctx.key &&
                        ctx.key.algo === clientPublic.type &&
                        ctx.key.data.equals(clientPublic.getPublicSSH())
                    ) {
                        if (!ctx.signature) return ctx.accept();
                        return clientPublic.verify(
                            ctx.blob,
                            ctx.signature,
                            ctx.hashAlgo
                        )
                            ? ctx.accept()
                            : ctx.reject();
                    }
                    ctx.reject(['password', 'publickey']);
                }
            );
            client.on('ready', () => {
                client.on(
                    'tcpip',
                    (
                        accept: () => NodeJS.ReadWriteStream,
                        reject: () => void,
                        info: { destIP: string; destPort: number }
                    ) => {
                        forwards.push(`${info.destIP}:${info.destPort}`);
                        // 模拟被防火墙丢包的地址：一直不应答。
                        if (info.destIP === SILENT_HOST) return;
                        const upstream = net.connect(
                            info.destPort,
                            info.destIP
                        );
                        upstream.once('connect', () => {
                            const stream = accept();
                            stream.pipe(upstream).pipe(stream);
                            upstream.on('error', () => {});
                        });
                        upstream.once('error', () => reject());
                    }
                );
            });
        }
    );
    return new Promise<Started>((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            resolve({
                port: server.address().port,
                forwards,
                close: () =>
                    new Promise<void>((done) => {
                        clients.forEach((c) => c.end());
                        server.close(() => done());
                    }),
            });
        });
    });
}

// 假的“数据库”：原样返回收到的内容。
let echo: net.Server;
let echoPort = 0;
let closedPort = 0;
let ssh: Started;

const sshConfig = (extra = {}) => ({
    host: '127.0.0.1',
    port: ssh.port,
    user: 'tester',
    auth: 'password',
    secret: PASSWORD,
    ...extra,
});
const target = (extra = {}) => ({
    host: '127.0.0.1',
    port: echoPort,
    user: 'db',
    ssh: sshConfig(),
    ...extra,
});

const roundTrip = (port: number, text: string) =>
    new Promise<string>((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1', () => socket.write(text));
        socket.once('data', (data) => {
            resolve(data.toString());
            socket.destroy();
        });
        socket.once('error', reject);
        socket.once('close', () => reject(new Error('closed')));
    });

const confirmations: unknown[] = [];
const trustAll = async (request: unknown) => {
    confirmations.push(request);
    return true;
};

beforeAll(async () => {
    tunnel.setKnownHostsFile(knownHosts);
    echo = net.createServer((socket) => socket.pipe(socket));
    await new Promise<void>((resolve) =>
        echo.listen(0, '127.0.0.1', () => resolve())
    );
    echoPort = (echo.address() as net.AddressInfo).port;
    const probe = net.createServer();
    await new Promise<void>((resolve) =>
        probe.listen(0, '127.0.0.1', () => resolve())
    );
    closedPort = (probe.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    ssh = await startSshServer();
});

afterEach(() => {
    tunnel.closeAllTunnels();
    tunnel.setHostKeyConfirmer(null);
    confirmations.length = 0;
});

afterAll(async () => {
    await ssh.close();
    await new Promise<void>((resolve) => echo.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('SSH 隧道：主机密钥', () => {
    it('第一次连接没有确认方式时拒绝并给出指纹（命令行）', async () => {
        fs.rmSync(knownHosts, { force: true });
        await expect(
            tunnel.acquireTunnel(target(), 'postgresql')
        ).rejects.toMatchObject({
            code: 'SSH_HOSTKEY_UNKNOWN',
            message: expect.stringContaining('SHA256:'),
        });
    });

    it('用户不信任时取消连接，也不记住', async () => {
        fs.rmSync(knownHosts, { force: true });
        tunnel.setHostKeyConfirmer(async () => false);
        await expect(
            tunnel.acquireTunnel(target(), 'postgresql')
        ).rejects.toMatchObject({ code: 'SSH_HOSTKEY_REJECTED' });
        expect(fs.existsSync(knownHosts)).toBe(false);
    });

    it('确认后连接成功、记住指纹，下次不再询问；数据经跳板机转发到数据库', async () => {
        fs.rmSync(knownHosts, { force: true });
        tunnel.setHostKeyConfirmer(trustAll);
        const opened = await tunnel.acquireTunnel(target(), 'postgresql', {
            owner: 7,
        });
        expect(confirmations).toHaveLength(1);
        expect(confirmations[0]).toMatchObject({
            owner: 7,
            host: '127.0.0.1',
            port: ssh.port,
            keyType: 'ssh-ed25519',
            fingerprint: expect.stringMatching(/^SHA256:[\w+/]+$/),
        });
        expect(opened.connection.host).toBe('127.0.0.1');
        expect(opened.connection.port).not.toBe(echoPort);
        expect(opened.connection.tlsServername).toBe('127.0.0.1');
        expect(await roundTrip(opened.connection.port, '你好')).toBe('你好');
        expect(ssh.forwards.at(-1)).toBe(`127.0.0.1:${echoPort}`);
        const saved = JSON.parse(fs.readFileSync(knownHosts, 'utf8'));
        expect(Object.keys(saved.hosts)).toEqual([`127.0.0.1:${ssh.port}`]);
        expect(JSON.stringify(saved)).not.toContain(PASSWORD);
        opened.release();
        tunnel.closeAllTunnels();
        const again = await tunnel.acquireTunnel(target(), 'postgresql');
        expect(confirmations).toHaveLength(1);
        again.release();
    });

    it('同一台跳板机换了主机密钥时拒绝连接，不询问；忘记指纹后重新确认', async () => {
        tunnel.setHostKeyConfirmer(trustAll);
        // 记住的是另一把密钥的指纹，相当于跳板机换了密钥。
        tunnel.trustHost(
            '127.0.0.1',
            ssh.port,
            'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
            'ssh-ed25519'
        );
        const error = await tunnel
            .acquireTunnel(target(), 'postgresql')
            .catch((e: Error) => e);
        expect(error).toMatchObject({ code: 'SSH_HOSTKEY_CHANGED' });
        expect(error.message).toContain('记住的指纹：SHA256:AAAA');
        expect(error.message).toContain('忘记跳板机指纹');
        expect(confirmations).toHaveLength(0);
        expect(tunnel.forgetHost('127.0.0.1', ssh.port)).toBe(true);
        const ok = await tunnel.acquireTunnel(target(), 'postgresql');
        expect(confirmations).toHaveLength(1);
        ok.release();
    });
});

describe('SSH 隧道：登录和报错', () => {
    it('跳板机密码错误', async () => {
        tunnel.setHostKeyConfirmer(trustAll);
        await expect(
            tunnel.acquireTunnel(
                target({ ssh: sshConfig({ secret: 'wrong' }) }),
                'postgresql'
            )
        ).rejects.toMatchObject({
            code: 'SSH_AUTH_FAILED',
            message: expect.stringContaining('用户名或密码错误'),
        });
    });

    it('跳板机端口不通时说明是跳板机的问题', async () => {
        await expect(
            tunnel.acquireTunnel(
                target({ ssh: sshConfig({ port: closedPort }) }),
                'postgresql'
            )
        ).rejects.toMatchObject({
            code: 'SSH_CONNECT_FAILED',
            message: expect.stringContaining(
                `跳板机 127.0.0.1:${closedPort} 拒绝连接`
            ),
        });
    });

    it('私钥登录：带口令的私钥要填口令，口令错了给出提示', async () => {
        tunnel.setHostKeyConfirmer(trustAll);
        const key = (secret: string) =>
            target({
                ssh: sshConfig({ auth: 'key', keyPath: keyFile, secret }),
            });
        const ok = await tunnel.acquireTunnel(key(PASSPHRASE), 'mysql');
        expect(await roundTrip(ok.connection.port, 'key')).toBe('key');
        ok.release();
        await expect(
            tunnel.acquireTunnel(key(''), 'mysql')
        ).rejects.toMatchObject({ code: 'SSH_KEY_PASSPHRASE' });
        await expect(
            tunnel.acquireTunnel(key('bad'), 'mysql')
        ).rejects.toMatchObject({ code: 'SSH_KEY_PASSPHRASE' });
        await expect(
            tunnel.acquireTunnel(
                target({
                    ssh: sshConfig({
                        auth: 'key',
                        keyPath: path.join(dir, 'missing'),
                    }),
                }),
                'mysql'
            )
        ).rejects.toThrow('找不到私钥文件');
    });

    it('跳板机连不上数据库时说明是跳板机到数据库这一段', async () => {
        tunnel.setHostKeyConfirmer(trustAll);
        const driver = {
            openSession: (conn: { host: string; port: number }) =>
                new Promise((resolve, reject) => {
                    const socket = net.connect(conn.port, conn.host);
                    socket.once('data', () => resolve({}));
                    socket.once('close', () =>
                        reject(
                            Object.assign(new Error('Connection terminated'), {
                                code: 'ECONNRESET',
                            })
                        )
                    );
                    socket.once('error', () => {});
                }),
        };
        const error = await tunnel
            .openSessionVia(driver, target({ port: closedPort }), 'postgresql')
            .catch((e: Error) => e);
        expect(error).toMatchObject({ code: 'SSH_FORWARD_FAILED' });
        expect(error.message).toContain(
            `跳板机连不上数据库 127.0.0.1:${closedPort}`
        );
    });

    it('跳板机一直连不上数据库、驱动先超时时，也说明是跳板机到数据库这一段', async () => {
        tunnel.setHostKeyConfirmer(trustAll);
        const driver = {
            openSession: (conn: { host: string; port: number }) =>
                new Promise((_resolve, reject) => {
                    const socket = net.connect(conn.port, conn.host);
                    socket.once('error', () => {});
                    setTimeout(() => {
                        socket.destroy();
                        reject(new Error('timeout expired'));
                    }, 300);
                }),
        };
        const error = await tunnel
            .openSessionVia(
                driver,
                target({ host: SILENT_HOST, port: 5432 }),
                'postgresql'
            )
            .catch((e: Error) => e);
        expect(error).toMatchObject({ code: 'SSH_FORWARD_FAILED' });
        expect(error.message).toContain(
            `跳板机没能在规定时间内连上数据库 ${SILENT_HOST}:5432`
        );
        expect(error.message).toContain('timeout expired');
    });

    it('Oracle 连接描述符和 SQL Server 命名实例不能走隧道；SQLite 忽略隧道', async () => {
        await expect(
            tunnel.acquireTunnel(
                target({ host: '(DESCRIPTION=(ADDRESS=(HOST=h)))' }),
                'oracle'
            )
        ).rejects.toMatchObject({ code: 'SSH_BAD_TARGET' });
        await expect(
            tunnel.acquireTunnel(
                target({ host: 'db\\SQLEXPRESS' }),
                'sql_server'
            )
        ).rejects.toMatchObject({ code: 'SSH_BAD_TARGET' });
        const lite = await tunnel.acquireTunnel(
            target({ host: 'd:/a.db' }),
            'sqlite'
        );
        expect(lite.tunneled).toBe(false);
        expect(lite.connection.host).toBe('d:/a.db');
    });
});

describe('SSH 隧道：共用和会话', () => {
    it('设置相同的会话共用一条隧道；最后一个释放后关闭', async () => {
        tunnel.setHostKeyConfirmer(trustAll);
        const a = await tunnel.acquireTunnel(target(), 'postgresql');
        const b = await tunnel.acquireTunnel(target(), 'postgresql');
        expect(b.connection.port).toBe(a.connection.port);
        expect(tunnel.tunnelCount()).toBe(1);
        const c = await tunnel.acquireTunnel(
            target({ ssh: sshConfig({ port: String(ssh.port) }) }),
            'postgresql'
        );
        expect(c.connection.port).toBe(a.connection.port);
        a.release();
        b.release();
        c.release();
        expect(a.alive()).toBe(true);
        tunnel.closeAllTunnels();
        expect(a.alive()).toBe(false);
        expect(tunnel.tunnelCount()).toBe(0);
    });

    it('查询标签的会话走隧道；跳板机设置变了换新会话', async () => {
        tunnel.setHostKeyConfirmer(trustAll);
        const opened: { host: string; port: number }[] = [];
        const fake = {
            openSession: async (conn: { host: string; port: number }) => {
                opened.push({ host: conn.host, port: conn.port });
                let closed = false;
                return {
                    alive: () => !closed,
                    query: async () => [
                        {
                            columns: [{ name: 'echo' }],
                            rows: [[await roundTrip(conn.port, 'ping')]],
                        },
                    ],
                    close: async () => {
                        closed = true;
                    },
                };
            },
        };
        const saved = drivers.postgresql;
        drivers.postgresql = fake;
        const tab = {
            owner: 9401,
            tabId: 'ssh1',
            databaseType: 'postgresql',
            connection: target(),
        };
        try {
            const sets = await sessions.runInTab(
                tab,
                (s: { query: () => unknown }) => s.query()
            );
            expect(sets[0].rows).toEqual([['ping']]);
            expect(opened[0].host).toBe('127.0.0.1');
            expect(opened[0].port).not.toBe(echoPort);
            await sessions.runInTab(tab, () => null);
            expect(opened).toHaveLength(1);
            await sessions.runInTab(
                {
                    ...tab,
                    connection: target({
                        ssh: sshConfig({
                            user: 'tester',
                            port: ssh.port,
                            secret: PASSWORD,
                            host: 'localhost',
                        }),
                    }),
                },
                () => null
            );
            expect(opened).toHaveLength(2);
        } finally {
            await sessions.closeOwner(tab.owner);
            drivers.postgresql = saved;
        }
    });
});

describe('跳板机设置的保存和授权', () => {
    it('项目文件里只有跳板机的地址、用户名、认证方式和私钥路径', () => {
        const saved = toProjectConnection({
            id: 'c1',
            name: '测试',
            host: 'db.internal',
            ssh: {
                host: ' jump.example.com ',
                port: 2222,
                user: 'ops',
                auth: 'key',
                keyPath: 'C:\\keys\\id_ed25519',
                secret: '口令',
            },
        });
        expect(saved.ssh).toEqual({
            host: 'jump.example.com',
            port: 2222,
            user: 'ops',
            auth: 'key',
            keyPath: 'C:\\keys\\id_ed25519',
        });
        expect(JSON.stringify(saved)).not.toContain('口令');
        expect(
            toProjectConnection({
                id: 'c3',
                name: 'y',
                host: 'h',
                ssh: { host: 'j', port: ' 2200 ', user: 'u', auth: 'password' },
            }).ssh
        ).toEqual({ host: 'j', port: 2200, user: 'u', auth: 'password' });
        expect(
            toProjectConnection({
                id: 'c2',
                name: 'x',
                host: 'h',
                ssh: { host: '', user: '', auth: 'password' },
            }).ssh
        ).toBeUndefined();
    });

    it('跳板机换了，之前的授权失效；没有跳板机的旧授权照常有效', () => {
        const base = { env: 'dev', host: 'db', port: '5432', user: 'u' };
        const jump = { host: 'jump', port: 22, user: 'ops' };
        expect(grantStillValid(base, base)).toBe(true);
        expect(
            grantStillValid({ ...base, ssh: jump }, { ...base, ssh: jump })
        ).toBe(true);
        expect(
            grantStillValid(
                { ...base, ssh: jump },
                { ...base, ssh: { ...jump, host: 'other' } }
            )
        ).toBe(false);
        expect(grantStillValid(base, { ...base, ssh: jump })).toBe(false);
        expect(
            grantStillValid(
                { ...base, ssh: jump },
                { ...base, ssh: { ...jump, port: '22', secret: 'x' } }
            )
        ).toBe(true);
    });
});
