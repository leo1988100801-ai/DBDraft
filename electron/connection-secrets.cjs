const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const {
    normalizeGuard,
    grantStillValid,
    normalizeAiOptions,
} = require('./connection-guard.cjs');

/**
 * Connection passwords and the per-connection grants ("allow AI", "allow
 * command line") live only on this machine, keyed by scope and connection id.
 * A scope is `project-<projectId>` or `local-<databaseType>` for connections
 * saved outside a project. The renderer can set, clear and copy passwords but
 * never read them back; the main process fills them into database requests.
 */
const storeFile = () =>
    path.join(app.getPath('userData'), 'connection-secrets.json');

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
        return {
            passwords:
                data.passwords && typeof data.passwords === 'object'
                    ? data.passwords
                    : {},
            grants:
                data.grants && typeof data.grants === 'object'
                    ? data.grants
                    : {},
        };
    } catch {
        return { passwords: {}, grants: {} };
    }
}

function writeStore(store) {
    fs.mkdirSync(path.dirname(storeFile()), { recursive: true });
    fs.writeFileSync(
        storeFile(),
        JSON.stringify({ version: 1, ...store }, null, 2)
    );
}

const canEncrypt = () => safeStorage.isEncryptionAvailable();

function decrypt(cipher) {
    if (typeof cipher !== 'string' || !cipher || !canEncrypt()) return null;
    try {
        return safeStorage.decryptString(Buffer.from(cipher, 'base64'));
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
        if (!canEncrypt()) throw new Error('系统加密不可用，无法保存密码');
        store.passwords[key] = safeStorage
            .encryptString(plain)
            .toString('base64');
    } else {
        delete store.passwords[key];
    }
    writeStore(store);
    return true;
}

function getPassword(scope, id) {
    return decrypt(readStore().passwords[keyOf(scope, id)]);
}

function copyPassword(from, to) {
    const store = readStore();
    const cipher = store.passwords[keyOf(from?.scope, from?.id)];
    if (!cipher) return false;
    store.passwords[keyOf(to?.scope, to?.id)] = cipher;
    writeStore(store);
    return true;
}

function removeConnection(scope, id) {
    const key = keyOf(scope, id);
    sessionPasswords.delete(key);
    const store = readStore();
    delete store.passwords[key];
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
    if (
        !ref ||
        (typeof connection.password === 'string' && connection.password)
    )
        return connection;
    // 刚填的（没勾记住）比之前保存的新，优先用。
    const password =
        sessionPasswords.get(keyOf(ref.scope, ref.id)) ??
        getPassword(ref.scope, ref.id) ??
        '';
    return { ...connection, password };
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
    copyPassword,
    copyCliGrant,
    removeConnection,
    getGrants,
    connectionStatus,
};
