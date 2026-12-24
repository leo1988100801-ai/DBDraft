// SSH 隧道：通过跳板机连数据库。在本机 127.0.0.1 上开一个随机端口，连进来的每条连接
// 经跳板机转发到数据库；驱动连这个本机端口。连接设置相同的会话共用一条隧道，
// 最后一个会话关闭后稍等片刻再断开。跳板机的主机密钥第一次连接时由用户确认并记住，
// 以后指纹变了拒绝连接。
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { CONNECT_TIMEOUT_MS } = require('./connection.cjs');

const DEFAULT_PORTS = {
    postgresql: 5432,
    cockroachdb: 26257,
    mysql: 3306,
    mariadb: 3306,
    sql_server: 1433,
    oracle: 1521,
};
const LINGER_MS = 15000;
const KEEPALIVE_MS = 30000;

// ---- 记住的主机密钥 ----

let knownHostsFile = null;
function knownHostsPath() {
    if (knownHostsFile) return knownHostsFile;
    return path.join(
        require('../data-dir.cjs').dataDir(),
        'ssh-known-hosts.json'
    );
}

/** 测试用：换一个记住主机密钥的文件。 */
function setKnownHostsFile(file) {
    knownHostsFile = file;
}

function readKnownHosts() {
    try {
        const data = JSON.parse(fs.readFileSync(knownHostsPath(), 'utf8'));
        return data && typeof data.hosts === 'object' && data.hosts
            ? data.hosts
            : {};
    } catch {
        return {};
    }
}

function writeKnownHosts(hosts) {
    const file = knownHostsPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, hosts }, null, 2));
}

const hostKeyOf = (host, port) =>
    `${String(host).trim().toLowerCase()}:${Number(port) || 22}`;

function trustHost(host, port, fingerprint, keyType) {
    const hosts = readKnownHosts();
    hosts[hostKeyOf(host, port)] = {
        fingerprint,
        keyType,
        trustedAt: new Date().toISOString(),
    };
    writeKnownHosts(hosts);
}

function forgetHost(host, port) {
    const hosts = readKnownHosts();
    const key = hostKeyOf(host, port);
    if (!hosts[key]) return false;
    delete hosts[key];
    writeKnownHosts(hosts);
    return true;
}

function fingerprintOf(key) {
    const digest = createHash('sha256').update(key).digest('base64');
    return `SHA256:${digest.replace(/=+$/, '')}`;
}

// 主机密钥的第一段是类型名（如 ssh-ed25519）。
function keyTypeOf(key) {
    try {
        const length = key.readUInt32BE(0);
        return key.subarray(4, 4 + length).toString('latin1');
    } catch {
        return '';
    }
}

// 界面登记的确认方式：({ owner, host, port, fingerprint, keyType }) => Promise<boolean>。
// 没有登记（命令行）时，不认识的主机直接拒绝。
let confirmHostKey = null;
// 没有确认方式时的提示；服务器版命令行换成在交互终端里确认。
let unknownHostHint = (where, fingerprint) =>
    `第一次连接跳板机 ${where}，需要先在 DBDraft 里连接一次，核对并确认主机密钥指纹（${fingerprint}）。`;
function setHostKeyConfirmer(confirm, { unknownHint } = {}) {
    confirmHostKey = confirm;
    if (unknownHint) unknownHostHint = unknownHint;
}

// 同一台跳板机同时有几个连接在等确认时只问一次。
const pendingConfirms = new Map();

const sshError = (message, code) => Object.assign(new Error(message), { code });

// pause / resume：等用户确认时停掉连接超时，确认后重新计时。
async function verifyHostKey(ssh, owner, key, { pause, resume } = {}) {
    const fingerprint = fingerprintOf(key);
    const keyType = keyTypeOf(key);
    const where = `${ssh.host}:${ssh.port}`;
    const known = readKnownHosts()[hostKeyOf(ssh.host, ssh.port)];
    if (known) {
        if (known.fingerprint === fingerprint) return;
        throw sshError(
            `跳板机 ${where} 的主机密钥变了，可能有人冒充跳板机，已拒绝连接。\n记住的指纹：${known.fingerprint}\n现在的指纹：${fingerprint}\n确认是服务器换了密钥后，在连接设置里点“忘记跳板机指纹”，再连接时重新确认。`,
            'SSH_HOSTKEY_CHANGED'
        );
    }
    if (!confirmHostKey) {
        throw sshError(
            unknownHostHint(where, fingerprint),
            'SSH_HOSTKEY_UNKNOWN'
        );
    }
    const pendingKey = `${hostKeyOf(ssh.host, ssh.port)}|${fingerprint}`;
    let pending = pendingConfirms.get(pendingKey);
    if (!pending) {
        pending = Promise.resolve(
            confirmHostKey({
                owner,
                host: ssh.host,
                port: ssh.port,
                fingerprint,
                keyType,
            })
        )
            .catch(() => false)
            .finally(() => pendingConfirms.delete(pendingKey));
        pendingConfirms.set(pendingKey, pending);
    }
    pause?.();
    const trusted = await pending;
    resume?.();
    if (!trusted) {
        throw sshError(
            `没有信任跳板机 ${where} 的主机密钥，已取消连接。`,
            'SSH_HOSTKEY_REJECTED'
        );
    }
    trustHost(ssh.host, ssh.port, fingerprint, keyType);
}

// ---- 隧道 ----

/** 连接设置里的跳板机，整理成统一的样子；没有或不完整时返回 null。 */
function sshOf(connection) {
    const raw = connection?.ssh;
    if (!raw || typeof raw !== 'object') return null;
    const host = String(raw.host ?? '').trim();
    if (!host) return null;
    return {
        host,
        port: Number(String(raw.port ?? '').trim()) || 22,
        user: String(raw.user ?? '').trim(),
        auth: raw.auth === 'key' ? 'key' : 'password',
        keyPath: String(raw.keyPath ?? '').trim(),
        secret: typeof raw.secret === 'string' ? raw.secret : '',
    };
}

function targetOf(connection, databaseType) {
    const host = String(connection.host ?? '').trim();
    if (databaseType === 'oracle' && host.startsWith('(')) {
        throw sshError(
            '通过 SSH 隧道连接时不能填完整的连接描述符，请填主机、端口和服务名。',
            'SSH_BAD_TARGET'
        );
    }
    if (databaseType === 'sql_server' && host.includes('\\')) {
        throw sshError(
            '通过 SSH 隧道连接时不能用命名实例（主机\\实例名），请填主机和实例的端口。',
            'SSH_BAD_TARGET'
        );
    }
    const port =
        Number(connection.port) ||
        (databaseType === 'clickhouse'
            ? connection.ssl
                ? 8443
                : 8123
            : DEFAULT_PORTS[databaseType]);
    return { host, port };
}

function readPrivateKey(ssh) {
    if (!ssh.keyPath) {
        throw sshError('请选择跳板机的私钥文件', 'SSH_KEY_MISSING');
    }
    try {
        return fs.readFileSync(ssh.keyPath);
    } catch (error) {
        throw sshError(
            error?.code === 'ENOENT'
                ? `找不到私钥文件：${ssh.keyPath}`
                : `读不了私钥文件：${ssh.keyPath}（${error?.message ?? error}）`,
            'SSH_KEY_MISSING'
        );
    }
}

/** ssh2 和网络的报错换成说明是跳板机哪里出了问题的中文提示。 */
function explainSshError(error, ssh) {
    if (String(error?.code ?? '').startsWith('SSH_')) return error;
    const where = `${ssh.host}:${ssh.port}`;
    const message = String(error?.message ?? error);
    const raw = `\n（原始错误：${message}）`;
    if (error?.level === 'client-authentication') {
        return sshError(
            ssh.auth === 'key'
                ? `跳板机 ${where} 不接受这个私钥，请检查用户名和私钥。`
                : `跳板机 ${where} 的用户名或密码错误。`,
            'SSH_AUTH_FAILED'
        );
    }
    if (/encrypted .*no passphrase/i.test(message)) {
        return sshError('私钥有口令，请填写私钥口令。', 'SSH_KEY_PASSPHRASE');
    }
    if (
        /cannot parse privatekey|bad passphrase|integrity check failed/i.test(
            message
        )
    ) {
        return sshError(
            `私钥口令不对，或私钥格式不支持。${raw}`,
            'SSH_KEY_PASSPHRASE'
        );
    }
    const hints = {
        ENOTFOUND: `找不到跳板机 ${ssh.host}（域名解析失败），请检查跳板机地址。`,
        EAI_AGAIN: `暂时无法解析跳板机 ${ssh.host}，请检查网络后重试。`,
        ECONNREFUSED: `跳板机 ${where} 拒绝连接，请检查跳板机的地址和端口。`,
        ETIMEDOUT: `连接跳板机 ${where} 超时，请检查网络、VPN 或跳板机的白名单。`,
        ECONNRESET: `与跳板机 ${where} 的连接被断开。`,
        EHOSTUNREACH: `连不到跳板机 ${where}，请检查网络。`,
    };
    if (hints[error?.code]) {
        return sshError(`${hints[error.code]}${raw}`, 'SSH_CONNECT_FAILED');
    }
    if (
        error?.level === 'client-timeout' ||
        /timed out while waiting for handshake/i.test(message)
    ) {
        return sshError(
            `连接跳板机 ${where} 超时（没有完成 SSH 握手），请检查端口是不是 SSH 服务。`,
            'SSH_CONNECT_FAILED'
        );
    }
    return sshError(`连接跳板机 ${where} 失败。${raw}`, 'SSH_CONNECT_FAILED');
}

const tunnels = new Map();

function tunnelKey(ssh, target) {
    return createHash('sha256')
        .update(
            JSON.stringify([
                ssh.host.toLowerCase(),
                ssh.port,
                ssh.user,
                ssh.auth,
                ssh.keyPath,
                ssh.secret,
                target.host.toLowerCase(),
                target.port,
            ])
        )
        .digest('hex');
}

function closeTunnel(tunnel) {
    if (tunnel.closed) return;
    tunnel.closed = true;
    clearTimeout(tunnel.lingerTimer);
    if (tunnels.get(tunnel.key) === tunnel) tunnels.delete(tunnel.key);
    for (const socket of tunnel.sockets) socket.destroy();
    tunnel.server?.close();
    tunnel.client?.end();
}

async function startTunnel(tunnel, ssh, target, owner) {
    const { Client } = require('ssh2');
    const privateKey = ssh.auth === 'key' ? readPrivateKey(ssh) : undefined;
    const client = new Client();
    tunnel.client = client;
    let verifyFailure = null;
    await new Promise((resolve, reject) => {
        let settled = false;
        let timer = null;
        const fail = (error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            client.end();
            reject(verifyFailure ?? explainSshError(error, ssh));
        };
        // 自己计连接超时（不用 ssh2 的 readyTimeout），等用户确认指纹的时间不算。
        const pause = () => clearTimeout(timer);
        const resume = () => {
            clearTimeout(timer);
            timer = setTimeout(
                () =>
                    fail(
                        Object.assign(
                            new Error('Timed out while waiting for handshake'),
                            {
                                level: 'client-timeout',
                            }
                        )
                    ),
                CONNECT_TIMEOUT_MS
            );
        };
        resume();
        client.once('ready', () => {
            settled = true;
            clearTimeout(timer);
            resolve();
        });
        client.once('error', fail);
        client.once('close', () =>
            fail(
                sshError(
                    `跳板机 ${ssh.host}:${ssh.port} 断开了连接。`,
                    'SSH_CONNECT_FAILED'
                )
            )
        );
        try {
            client.connect({
                host: ssh.host,
                port: ssh.port,
                username: ssh.user,
                ...(ssh.auth === 'key'
                    ? {
                          privateKey,
                          ...(ssh.secret ? { passphrase: ssh.secret } : {}),
                      }
                    : { password: ssh.secret }),
                readyTimeout: 0,
                keepaliveInterval: KEEPALIVE_MS,
                keepaliveCountMax: 3,
                hostVerifier: (key, verify) => {
                    verifyHostKey(ssh, owner, key, { pause, resume }).then(
                        () => verify(true),
                        (error) => {
                            verifyFailure = error;
                            verify(false);
                        }
                    );
                },
            });
        } catch (error) {
            fail(error);
        }
    });
    // 跳板机断开后隧道作废：已有的连接跟着断开，下次使用时重新连接跳板机。
    client.on('error', () => {});
    client.on('close', () => closeTunnel(tunnel));
    const server = net.createServer((socket) => {
        tunnel.sockets.add(socket);
        socket.on('close', () => tunnel.sockets.delete(socket));
        socket.on('error', () => {});
        tunnel.pendingForwards += 1;
        client.forwardOut(
            '127.0.0.1',
            socket.remotePort ?? 0,
            target.host,
            target.port,
            (error, stream) => {
                tunnel.pendingForwards -= 1;
                if (error) {
                    tunnel.forwardError = error;
                    socket.destroy();
                    return;
                }
                tunnel.forwardError = null;
                if (socket.destroyed) {
                    stream.destroy();
                    return;
                }
                stream.on('error', () => socket.destroy());
                socket.pipe(stream).pipe(socket);
                stream.on('close', () => socket.destroy());
                socket.on('close', () => stream.destroy());
            }
        );
    });
    tunnel.server = server;
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    tunnel.localPort = server.address().port;
}

/**
 * 打开（或共用）一条到数据库的隧道。返回改成本机端口的连接设置和 release；
 * 用完调 release，最后一个使用方释放后隧道稍等片刻关闭。
 */
async function acquireTunnel(connection, databaseType, { owner } = {}) {
    const ssh = sshOf(connection);
    if (!ssh || databaseType === 'sqlite') {
        return {
            connection,
            tunneled: false,
            release: () => {},
            alive: () => true,
        };
    }
    if (!ssh.user) throw sshError('请填写跳板机的用户名', 'SSH_BAD_CONFIG');
    const target = targetOf(connection, databaseType);
    const key = tunnelKey(ssh, target);
    let tunnel = tunnels.get(key);
    if (!tunnel || tunnel.closed) {
        tunnel = {
            key,
            target,
            refs: 0,
            sockets: new Set(),
            pendingForwards: 0,
            closed: false,
        };
        tunnels.set(key, tunnel);
        tunnel.ready = startTunnel(tunnel, ssh, target, owner).catch(
            (error) => {
                closeTunnel(tunnel);
                throw error;
            }
        );
    }
    tunnel.refs += 1;
    clearTimeout(tunnel.lingerTimer);
    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        tunnel.refs -= 1;
        if (tunnel.refs > 0 || tunnel.closed) return;
        tunnel.lingerTimer = setTimeout(() => {
            if (tunnel.refs === 0) closeTunnel(tunnel);
        }, LINGER_MS);
        tunnel.lingerTimer.unref?.();
    };
    try {
        await tunnel.ready;
    } catch (error) {
        release();
        throw error;
    }
    return {
        connection: {
            ...connection,
            host: '127.0.0.1',
            port: tunnel.localPort,
            // 走隧道时证书上的名字是数据库的真实地址。
            tlsServername: target.host,
        },
        tunneled: true,
        release,
        alive: () => !tunnel.closed,
        forwardError: () => tunnel.forwardError,
        forwardPending: () => tunnel.pendingForwards > 0,
        target,
    };
}

/** 跳板机连不上数据库时，换成说明是跳板机到数据库这一段的问题。 */
function explainForwardError(tunnel, error) {
    const reason = tunnel.forwardError?.();
    const { host, port } = tunnel.target;
    // 数据库端口不通且被防火墙丢包时，跳板机一直在连，驱动先超时。
    if (!reason && tunnel.forwardPending?.()) {
        return sshError(
            `已连上跳板机，但跳板机没能在规定时间内连上数据库 ${host}:${port}。请检查数据库地址和端口是否是从跳板机看到的地址，以及跳板机到数据库的网络和防火墙。\n（原始错误：${error?.message ?? error}）`,
            'SSH_FORWARD_FAILED'
        );
    }
    if (!reason) return error;
    return sshError(
        `已连上跳板机，但跳板机连不上数据库 ${host}:${port}（${reason.message ?? reason}）。请检查数据库地址和端口是否是从跳板机看到的地址，以及跳板机是否允许端口转发。`,
        'SSH_FORWARD_FAILED'
    );
}

/**
 * 通过隧道（有设置时）打开驱动会话：会话关闭时释放隧道；隧道断了会话就不可用。
 */
async function openSessionVia(driver, connection, databaseType, options = {}) {
    const tunnel = await acquireTunnel(connection, databaseType, options);
    let session;
    try {
        session = await driver.openSession(tunnel.connection, options);
    } catch (error) {
        tunnel.release();
        throw tunnel.tunneled ? explainForwardError(tunnel, error) : error;
    }
    if (!tunnel.tunneled) return session;
    const close = session.close.bind(session);
    const alive = session.alive.bind(session);
    session.close = async () => {
        try {
            await close();
        } finally {
            tunnel.release();
        }
    };
    session.alive = () => tunnel.alive() && alive();
    return session;
}

const closeAllTunnels = () => {
    for (const tunnel of [...tunnels.values()]) closeTunnel(tunnel);
};

module.exports = {
    acquireTunnel,
    openSessionVia,
    closeAllTunnels,
    setHostKeyConfirmer,
    setKnownHostsFile,
    trustHost,
    forgetHost,
    fingerprintOf,
    sshOf,
    explainSshError,
    tunnelCount: () => tunnels.size,
};
