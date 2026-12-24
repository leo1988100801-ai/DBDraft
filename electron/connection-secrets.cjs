const fs = require('node:fs');
const path = require('node:path');
const {
    normalizeGuard,
    grantStillValid,
    normalizeAiOptions,
} = require('./connection-guard.cjs');
const { dataDir } = require('./data-dir.cjs');

/**
 * Connection passwords and the per-connection grants ("allow AI", "allow
 * command line") live only on this machine, keyed by scope and connection id.
 * A scope is `project-<projectId>` or `local-<databaseType>` for connections
 * saved outside a project. The renderer can set, clear and copy passwords but
 * never read them back; the main process fills them into database requests.
 */
const storeFile = () => path.join(dataDir(), 'connection-secrets.json');

// 加密方式：桌面版用系统加密（safeStorage），服务器版命令行启动时换成本机密钥文件加密。
const electronCipher = {
    available: () => require('electron').safeStorage.isEncryptionAvailable(),
    encrypt: (plain) =>
        require('electron').safeStorage.encryptString(plain).toString('base64'),
    decrypt: (cipher) =>
        require('electron').safeStorage.decryptString(
            Buffer.from(cipher, 'base64')
        ),
};
let cipherImpl = electronCipher;

function setSecretCipher(cipher) {
    cipherImpl = cipher ?? electronCipher;
}

const KEY_PART = /^[\w.:-]{1,120}$/;

const keyOf = (scope, id) => {
    if (!KEY_PART.test(String(scope)) || !KEY_PART.test(String(id))) {
        throw new Error('连接标识无效');
    }
    return `${scope}/${id}`;
};

function readStore() {
    try {
        const data = JSON.parse(fs.readFileSync(storeFile(), 'utf8'));
        const section = (name) =>
            data[name] && typeof data[name] === 'object' ? data[name] : {};
        return {
            passwords: section('passwords'),
            // 跳板机的密码或私钥口令。
            sshSecrets: section('sshSecrets'),
            grants: section('grants'),
        };
    } catch {
        return { passwords: {}, sshSecrets: {}, grants: {} };
    }
}

// 文件只有本用户能读写（Windows 上权限由用户目录决定）。
function writeStore(store) {
    const file = storeFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, ...store }, null, 2), {
        mode: 0o600,
    });
    if (process.platform !== 'win32') fs.chmodSync(file, 0o600);
}

const canEncrypt = () => cipherImpl.available();

function encrypt(plain) {
    if (!canEncrypt()) throw new Error('系统加密不可用，无法保存密码');
    return cipherImpl.encrypt(plain);
}

function decrypt(cipher) {
    if (typeof cipher !== 'string' || !cipher || !canEncrypt()) return null;
    try {
        return cipherImpl.decrypt(cipher);
    } catch {
        return null;
    }
}

// 填写时没勾“记住密码”的，只放在内存里，程序退出就没了。
const sessionPasswords = new Map();

function setSessionPassword(scope, id, plain) {
    const key = keyOf(scope, id);
    if (typeof plain === 'string' && plain) sessionPasswords.set(key, plain);
    else sessionPasswords.delete(key);
    return true;
}

function setPassword(scope, id, plain) {
    const key = keyOf(scope, id);
    sessionPasswords.delete(key);
    const store = readStore();
    if (typeof plain === 'string' && plain) {
        store.passwords[key] = encrypt(plain);
    } else {
        delete store.passwords[key];
    }
    writeStore(store);
    return true;
}

function getPassword(scope, id) {
    return decrypt(readStore().passwords[keyOf(scope, id)]);
}

// 跳板机的密码或私钥口令：和数据库密码一样，记住的加密保存，没记住的只在内存里。
const sessionSshSecrets = new Map();

function setSessionSshSecret(scope, id, plain) {
    const key = keyOf(scope, id);
    if (typeof plain === 'string' && plain) sessionSshSecrets.set(key, plain);
    else sessionSshSecrets.delete(key);
    return true;
}

function setSshSecret(scope, id, plain) {
    const key = keyOf(scope, id);
    sessionSshSecrets.delete(key);
    const store = readStore();
    if (typeof plain === 'string' && plain) {
        store.sshSecrets[key] = encrypt(plain);
    } else {
        delete store.sshSecrets[key];
    }
    writeStore(store);
    return true;
}

function getSshSecret(scope, id) {
    const key = keyOf(scope, id);
    return sessionSshSecrets.get(key) ?? decrypt(readStore().sshSecrets[key]);
}

function copyPassword(from, to) {
    const store = readStore();
    const fromKey = keyOf(from?.scope, from?.id);
    const toKey = keyOf(to?.scope, to?.id);
    const cipher = store.passwords[fromKey];
    const sshCipher = store.sshSecrets[fromKey];
    if (!cipher && !sshCipher) return false;
    if (cipher) store.passwords[toKey] = cipher;
    if (sshCipher) store.sshSecrets[toKey] = sshCipher;
    writeStore(store);
    return !!cipher;
}

function removeConnection(scope, id) {
    const key = keyOf(scope, id);
    sessionPasswords.delete(key);
    sessionSshSecrets.delete(key);
    const store = readStore();
    delete store.passwords[key];
    delete store.sshSecrets[key];
    delete store.grants[key];
    writeStore(store);
    return true;
}

function setGrants(scope, id, grants, guard) {
    const key = keyOf(scope, id);
    const store = readStore();
    const ai = grants?.ai === true;
    const cli = grants?.cli === true;
    if (ai || cli) {
        store.grants[key] = {
            ai,
            cli,
            ...(ai
                ? { aiOptions: normalizeAiOptions(grants?.aiOptions, guard) }
                : {}),
            guard: normalizeGuard(guard),
            grantedAt: new Date().toISOString(),
        };
    } else {
        delete store.grants[key];
    }
    writeStore(store);
    return true;
}

function grantsFor(store, key, guard) {
    const grant = store.grants[key];
    if (!grant) {
        return {
            ai: false,
            cli: false,
            stale: false,
            aiOptions: normalizeAiOptions(null, guard),
        };
    }
    const valid = grantStillValid(grant.guard, guard);
    const ai = valid && grant.ai === true;
    return {
        ai,
        cli: valid && grant.cli === true,
        stale: !valid,
        aiOptions: normalizeAiOptions(ai ? grant.aiOptions : null, guard),
    };
}

/**
 * 命令行从旧项目复制连接时用：仍然有效的“允许命令行使用”跟着复制，授权时的连接条件不变；
 * AI 授权不复制。返回是否复制了。
 */
function copyCliGrant(from, to, guard) {
    const store = readStore();
    const fromKey = keyOf(from?.scope, from?.id);
    if (!grantsFor(store, fromKey, guard).cli) return false;
    store.grants[keyOf(to?.scope, to?.id)] = {
        ai: false,
        cli: true,
        guard: normalizeGuard(store.grants[fromKey].guard),
        grantedAt: new Date().toISOString(),
        copiedFrom: fromKey,
    };
    writeStore(store);
    return true;
}

/** Effective grants for one connection as it is described right now. */
function getGrants(scope, id, guard) {
    return grantsFor(readStore(), keyOf(scope, id), guard);
}

/** Per connection: whether a password is saved and which grants apply. */
function connectionStatus(scope, connections) {
    const store = readStore();
    const result = {};
    (Array.isArray(connections) ? connections : []).forEach((connection) => {
        const key = keyOf(scope, connection?.id);
        result[connection.id] = {
            hasPassword: !!store.passwords[key],
            hasSessionPassword: sessionPasswords.has(key),
            hasSshSecret: !!store.sshSecrets[key],
            hasSessionSshSecret: sessionSshSecrets.has(key),
            ...grantsFor(store, key, connection),
        };
    });
    return result;
}

/**
 * Moves ciphertext saved by 2.x in the renderer's storage into the store.
 * Returns the `scope/id` keys now held here, so the renderer only drops
 * those; ciphertext that cannot be decrypted right now is left alone.
 */
function importLegacy(entries) {
    const store = readStore();
    const held = [];
    let changed = false;
    (Array.isArray(entries) ? entries : []).forEach((entry) => {
        let key;
        try {
            key = keyOf(entry?.scope, entry?.id);
        } catch {
            return;
        }
        if (!store.passwords[key]) {
            if (decrypt(entry.cipher) === null) return;
            store.passwords[key] = entry.cipher;
            changed = true;
        }
        held.push(key);
    });
    if (changed) writeStore(store);
    return held;
}

/** Fills in the saved (or this-run-only) password for a saved connection. */
function withSavedPassword(connection) {
    const ref = connection?.ref;
    if (!ref) return connection;
    const filled = { ...connection };
    // 刚填的（没勾记住）比之前保存的新，优先用。
    if (!(typeof connection.password === 'string' && connection.password)) {
        filled.password =
            sessionPasswords.get(keyOf(ref.scope, ref.id)) ??
            getPassword(ref.scope, ref.id) ??
            '';
    }
    const ssh = connection.ssh;
    if (ssh && typeof ssh === 'object' && !ssh.secret) {
        filled.ssh = { ...ssh, secret: getSshSecret(ref.scope, ref.id) ?? '' };
    }
    return filled;
}

function registerConnectionSecretsIpc(ipcMain, guardInternal) {
    const handle = (channel, fn) =>
        ipcMain.handle(channel, (event, ...args) => {
            guardInternal(event);
            return fn(...args);
        });
    handle('conn:can-encrypt', canEncrypt);
    handle('conn:set-password', setPassword);
    handle('conn:set-session-password', setSessionPassword);
    handle('conn:set-ssh-secret', setSshSecret);
    handle('conn:set-session-ssh-secret', setSessionSshSecret);
    handle('conn:copy-password', copyPassword);
    handle('conn:remove', removeConnection);
    handle('conn:set-grants', setGrants);
    handle('conn:status', connectionStatus);
    handle('conn:import-legacy', importLegacy);
}

module.exports = {
    registerConnectionSecretsIpc,
    withSavedPassword,
    getPassword,
    setPassword,
    getSshSecret,
    setSshSecret,
    setGrants,
    setSecretCipher,
    copyPassword,
    copyCliGrant,
    removeConnection,
    getGrants,
    connectionStatus,
};
