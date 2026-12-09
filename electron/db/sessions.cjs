// 按“窗口 + 标签”保持数据库会话：同一标签的事务和会话变量在多次执行之间保留，
// 不同标签互不影响。空闲超过 30 分钟、标签关闭、窗口关闭或程序退出时释放。
const { createHash } = require('node:crypto');
const { driverFor } = require('./index.cjs');
const {
    normalizeConnection,
    explainNetworkError,
} = require('./connection.cjs');

const IDLE_MS = 30 * 60 * 1000;
const SWEEP_MS = 60 * 1000;
const CANCEL_WAIT_MS = 5000;

const sessions = new Map();

const keyOf = (owner, tabId) => `${owner}/${tabId}`;

// 连接设置有任何变化（含密码、只读）都要换新会话；密码只以摘要形式留在内存里。
function fingerprint(databaseType, connection) {
    const parts = [
        databaseType,
        connection.host,
        connection.port ?? '',
        connection.user ?? '',
        connection.database ?? '',
        connection.ssl ? 1 : 0,
        connection.readOnly ? 1 : 0,
        connection.password ?? '',
    ];
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

const disconnectCodes = new Set([
    'ECONNRESET',
    'EPIPE',
    'ETIMEDOUT',
    'ECONNREFUSED',
    'PROTOCOL_CONNECTION_LOST',
    'ERR_STREAM_DESTROYED',
]);
const disconnectMessages =
    /connection terminated|not queryable|closed state|socket hang up|connection lost/i;

function isDisconnect(error) {
    return (
        disconnectCodes.has(error?.code) ||
        disconnectMessages.test(error?.message ?? '')
    );
}

// 只释放指定的会话：同一标签可能已经换上了新会话，不能误关。
async function dispose(key, expected) {
    const entry = sessions.get(key);
    if (!entry || (expected && entry !== expected)) return;
    sessions.delete(key);
    entry.disposed = true;
    await entry.session?.close();
}

async function acquire(key, databaseType, raw) {
    const connection = normalizeConnection(raw);
    if (!connection.host) throw new Error('请填写主机地址');
    const driver = driverFor(databaseType);
    const print = fingerprint(databaseType, connection);
    const existing = sessions.get(key);
    if (existing?.busy) throw new Error('该标签正在执行，请等待完成或先取消');
    if (existing && existing.print === print && existing.session.alive()) {
        return existing;
    }
    // 连接设置没变而会话已断开（如被服务端结束）：重连后告诉界面之前的事务和会话设置丢了。
    const lost = !!existing && existing.print === print;
    if (existing) await dispose(key);
    const entry = {
        print,
        busy: true,
        lastUsed: Date.now(),
        session: null,
        target: { host: connection.host, port: connection.port },
    };
    sessions.set(key, entry);
    try {
        entry.session = await driver.openSession(connection, {
            keep: true,
            databaseType,
        });
    } catch (error) {
        if (sessions.get(key) === entry) sessions.delete(key);
        throw explainNetworkError(error, connection);
    }
    entry.busy = false;
    entry.session.reconnected = lost;
    // 连接过程中被取消：会话已被移除，刚建好的连接直接关掉。
    if (entry.disposed) {
        await entry.session.close();
        throw new Error('查询已取消');
    }
    return entry;
}

async function runOnEntry(key, entry, run) {
    if (entry.busy) throw new Error('该标签正在执行，请等待完成或先取消');
    entry.busy = true;
    entry.session.cancelRequested = false;
    try {
        return await run(entry.session);
    } catch (error) {
        if (entry.disposed) {
            const forced = new Error(
                '查询没有及时停下，已强制断开连接，未提交的事务已丢失。再执行一次会自动重连。'
            );
            forced.code = 'DB_DISCONNECTED';
            throw forced;
        }
        if (isDisconnect(error) || !entry.session.alive()) {
            await dispose(key, entry);
            const reason = explainNetworkError(error, entry.target).message;
            const wrapped = new Error(
                `与数据库的连接已断开，未提交的事务已丢失，再执行一次会自动重连。\n（${reason}）`
            );
            wrapped.code = 'DB_DISCONNECTED';
            throw wrapped;
        }
        throw error;
    } finally {
        entry.busy = false;
        entry.lastUsed = Date.now();
    }
}

// 在标签的会话上执行 run(session)，没有会话或连接设置变了就新开一个。
// 断开时不自动重试，避免写语句执行两遍；丢掉坏会话，下次执行时重新连接。
async function runInTab({ owner, tabId, databaseType, connection }, run) {
    const key = keyOf(owner, tabId);
    const entry = await acquire(key, databaseType, connection);
    return runOnEntry(key, entry, run);
}

// 在标签已有的会话上继续操作（如取下一批结果），会话不在了就报错。
async function withTabSession({ owner, tabId }, run) {
    const key = keyOf(owner, tabId);
    const entry = sessions.get(key);
    if (!entry?.session) {
        throw new Error('结果已失效（连接已关闭），请重新执行');
    }
    return runOnEntry(key, entry, run);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 取消标签上正在执行的语句。返回 idle（没有在执行）、cancelled（已停下）
// 或 forced（规定时间内没停下，已断开连接）。
async function cancelTab(owner, tabId, { waitMs = CANCEL_WAIT_MS } = {}) {
    const key = keyOf(owner, tabId);
    const entry = sessions.get(key);
    if (!entry?.busy) return 'idle';
    const deadline = Date.now() + waitMs;
    // 取消请求本身也可能卡住（如网络不通），最多等到截止时间。
    if (entry.session) {
        entry.session.cancelRequested = true;
        await Promise.race([
            entry.session.cancel?.().catch(() => {}),
            sleep(waitMs),
        ]);
    }
    while (entry.busy && Date.now() < deadline) await sleep(50);
    if (!entry.busy) return 'cancelled';
    if (entry.session) entry.session.forcedClose = true;
    await dispose(key, entry);
    return 'forced';
}

const closeTab = (owner, tabId) => dispose(keyOf(owner, tabId));

async function closeOwner(owner) {
    const prefix = `${owner}/`;
    await Promise.all(
        [...sessions.keys()]
            .filter((key) => key.startsWith(prefix))
            .map((key) => dispose(key))
    );
}

const closeAll = () =>
    Promise.all([...sessions.keys()].map((key) => dispose(key)));

async function sweep(now = Date.now()) {
    await Promise.all(
        [...sessions.entries()]
            .filter(
                ([, entry]) => !entry.busy && now - entry.lastUsed > IDLE_MS
            )
            .map(([key]) => dispose(key))
    );
}

setInterval(() => {
    sweep().catch(() => {});
}, SWEEP_MS).unref();

module.exports = {
    runInTab,
    withTabSession,
    cancelTab,
    closeTab,
    closeOwner,
    closeAll,
    sweep,
    isDisconnect,
    sessionCount: () => sessions.size,
};
