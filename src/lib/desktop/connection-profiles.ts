import type { DatabaseType } from '@/lib/domain/database-type';
import { generateId } from '@/lib/utils';
import {
    desktopBridge,
    isFileDatabase,
    type ConnectionGrants,
    type ConnectionGuard,
    type ConnectionLocalStatus,
    type ConnectionRef,
    type DatabaseConnection,
} from './desktop-bridge';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
    getProjectState,
    updateProjectConnections,
    useProject,
} from './project/project-store';
import { toProjectConnection, toProjectSsh } from './project/project-file';
import { guessConnectionEnv, type ConnectionEnv } from './connection-env';

export interface ConnectionProfile extends Omit<
    DatabaseConnection,
    'password' | 'ref'
> {
    id: string;
    name: string;
    env?: ConnectionEnv;
    readOnly?: boolean;
}

// Inside a project the connection list lives in the project file. Passwords
// and grants stay in the main process, keyed by this scope and the id.
const scope = (databaseType: DatabaseType) => {
    const project = getProjectState()?.project;
    return project ? `project-${project.id}` : `local-${databaseType}`;
};

export const connectionRef = (
    databaseType: DatabaseType,
    id: string
): ConnectionRef => ({ scope: scope(databaseType), id });

const profilesKey = (databaseType: DatabaseType) =>
    `chartdb-desktop-connections-${databaseType}`;
const lastUsedKey = (databaseType: DatabaseType) =>
    `chartdb-desktop-connection-last-${
        getProjectState()?.project
            ? `project-${getProjectState()!.project.id}`
            : databaseType
    }`;

const readJson = <T>(key: string, fallback: T): T => {
    try {
        const raw = localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
        return fallback;
    }
};

/** Connections saved on this machine outside any project (before 3.0). */
export const loadLocalProfiles = (
    databaseType: DatabaseType
): ConnectionProfile[] => {
    const list = readJson<ConnectionProfile[]>(profilesKey(databaseType), []);
    return Array.isArray(list)
        ? list
              .filter((p) => p && typeof p.id === 'string' && p.host)
              .map((p) => toProjectConnection(p))
        : [];
};

export const localConnectionRef = (
    databaseType: DatabaseType,
    id: string
): ConnectionRef => ({ scope: `local-${databaseType}`, id });

export const loadProfiles = (
    databaseType: DatabaseType
): ConnectionProfile[] => {
    const project = getProjectState()?.project;
    return project ? project.connections : loadLocalProfiles(databaseType);
};

const writeProfiles = (
    databaseType: DatabaseType,
    profiles: ConnectionProfile[]
) => {
    const normalized = profiles.map(toProjectConnection);
    if (getProjectState()?.project) {
        updateProjectConnections(() => normalized);
    } else {
        localStorage.setItem(
            profilesKey(databaseType),
            JSON.stringify(normalized)
        );
    }
    notifyConnectionStatus();
};

/** Inserts or replaces by id (or by name when the id is new). */
export const saveProfile = (
    databaseType: DatabaseType,
    profile: Omit<ConnectionProfile, 'id'> & { id?: string }
): ConnectionProfile => {
    const profiles = loadProfiles(databaseType);
    const existing =
        profiles.find((p) => p.id === profile.id) ??
        profiles.find(
            (p) =>
                p.name.trim().toLowerCase() ===
                profile.name.trim().toLowerCase()
        );
    const name = profile.name.trim();
    const env = profile.env ?? existing?.env ?? guessConnectionEnv(name);
    const saved = toProjectConnection({
        ...profile,
        // 没有跳板机设置项的界面（如导入时的直连面板）保存时保留原来的跳板机。
        ssh: 'ssh' in profile ? profile.ssh : existing?.ssh,
        name,
        env,
        readOnly: profile.readOnly ?? existing?.readOnly ?? env === 'prod',
        id: existing?.id ?? profile.id ?? generateId(),
    });
    writeProfiles(
        databaseType,
        existing
            ? profiles.map((p) => (p.id === existing.id ? saved : p))
            : [...profiles, saved]
    );
    return saved;
};

/** Removes the connection together with its saved password and grants. */
export const deleteProfile = async (databaseType: DatabaseType, id: string) => {
    const ref = connectionRef(databaseType, id);
    writeProfiles(
        databaseType,
        loadProfiles(databaseType).filter((p) => p.id !== id)
    );
    if (getLastUsedProfileId(databaseType) === id) {
        localStorage.removeItem(lastUsedKey(databaseType));
    }
    await desktopBridge?.connections?.remove(ref.scope, ref.id);
    notifyConnectionStatus();
};

export const getLastUsedProfileId = (databaseType: DatabaseType) =>
    localStorage.getItem(lastUsedKey(databaseType)) ?? undefined;

export const setLastUsedProfileId = (
    databaseType: DatabaseType,
    id: string | undefined
) => {
    if (id) localStorage.setItem(lastUsedKey(databaseType), id);
    else localStorage.removeItem(lastUsedKey(databaseType));
};

/** Re-reads the list whenever the open project's connections change. */
export const useConnectionProfiles = (databaseType: DatabaseType) => {
    const project = useProject();
    const connections = project?.project.connections;
    return useMemo(
        () => loadProfiles(databaseType),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [databaseType, connections]
    );
};

/**
 * The request for a saved connection. Without a typed password the main
 * process uses the one saved for this connection.
 */
export const profileToConnection = (
    databaseType: DatabaseType,
    profile: ConnectionProfile,
    password?: string
): DatabaseConnection => ({
    name: profile.name,
    host: profile.host,
    port: profile.port,
    user: profile.user,
    database: profile.database,
    ssl: profile.ssl,
    ...(password ? { password } : {}),
    ...(profile.ssh?.host ? { ssh: toProjectSsh(profile.ssh) } : {}),
    ref: connectionRef(databaseType, profile.id),
});

export const connectionGuard = (
    profile: ConnectionProfile
): ConnectionGuard => {
    const p = toProjectConnection(profile);
    return {
        env: p.env,
        readOnly: p.readOnly,
        host: p.host,
        port: p.port,
        user: p.user,
        database: p.database,
        ...(p.ssh
            ? { ssh: { host: p.ssh.host, port: p.ssh.port, user: p.ssh.user } }
            : {}),
    };
};

/** An empty password clears the saved one. */
export const savePassword = async (
    databaseType: DatabaseType,
    id: string,
    plain: string
) => {
    const ref = connectionRef(databaseType, id);
    await desktopBridge?.connections?.setPassword(ref.scope, ref.id, plain);
    notifyConnectionStatus();
};

export const saveGrants = async (
    databaseType: DatabaseType,
    profile: ConnectionProfile,
    grants: ConnectionGrants
) => {
    const ref = connectionRef(databaseType, profile.id);
    await desktopBridge?.connections?.setGrants(
        ref.scope,
        ref.id,
        grants,
        connectionGuard(profile)
    );
    notifyConnectionStatus();
};

export const hasSavedPassword = async (
    databaseType: DatabaseType,
    profile: ConnectionProfile
) => {
    const ref = connectionRef(databaseType, profile.id);
    const status = await desktopBridge?.connections
        ?.status(ref.scope, [{ id: profile.id, ...connectionGuard(profile) }])
        .catch(() => undefined);
    return !!status?.[profile.id]?.hasPassword;
};

/** 本机保存过密码，或本次运行里填过（没勾记住）。 */
export const hasUsablePassword = async (
    databaseType: DatabaseType,
    profile: ConnectionProfile
) => {
    const bridge = desktopBridge?.connections;
    if (!bridge || isFileDatabase(databaseType)) return true;
    const ref = connectionRef(databaseType, profile.id);
    const status = await bridge
        .status(ref.scope, [{ id: profile.id, ...connectionGuard(profile) }])
        .catch(() => undefined);
    const own = status?.[profile.id];
    return !!(own?.hasPassword || own?.hasSessionPassword);
};

/** 跳板机密码或私钥口令：remember 时加密保存在本机，否则只留在主进程内存里；空字符串清除。 */
export const saveSshSecret = async (
    databaseType: DatabaseType,
    id: string,
    plain: string,
    remember: boolean
) => {
    const ref = connectionRef(databaseType, id);
    const bridge = desktopBridge?.connections;
    if (remember) {
        await bridge?.setSshSecret?.(ref.scope, ref.id, plain);
    } else {
        await bridge?.setSshSecret?.(ref.scope, ref.id, '');
        await bridge?.setSessionSshSecret?.(ref.scope, ref.id, plain);
    }
    notifyConnectionStatus();
};

/** 只在主进程内存里保留到程序退出，不写进本机的密码存储。 */
export const saveSessionPassword = async (
    databaseType: DatabaseType,
    id: string,
    plain: string
) => {
    const ref = connectionRef(databaseType, id);
    await desktopBridge?.connections?.setSessionPassword?.(
        ref.scope,
        ref.id,
        plain
    );
    notifyConnectionStatus();
};

let statusVersion = 0;
const statusListeners = new Set<() => void>();
export const notifyConnectionStatus = () => {
    statusVersion++;
    statusListeners.forEach((listener) => listener());
};
const subscribeStatus = (listener: () => void) => {
    statusListeners.add(listener);
    return () => statusListeners.delete(listener);
};

const NO_STATUS: Record<string, ConnectionLocalStatus> = {};

/** Saved password and grants of each connection, read from main. */
export const useConnectionStatus = (
    databaseType: DatabaseType,
    profiles: ConnectionProfile[]
) => {
    const version = useSyncExternalStore(subscribeStatus, () => statusVersion);
    const [status, setStatus] = useState(NO_STATUS);
    const key = scope(databaseType);
    useEffect(() => {
        const bridge = desktopBridge?.connections;
        if (!bridge || !profiles.length) {
            setStatus(NO_STATUS);
            return;
        }
        let cancelled = false;
        bridge
            .status(
                key,
                profiles.map((p) => ({ id: p.id, ...connectionGuard(p) }))
            )
            .then((next) => !cancelled && setStatus(next))
            .catch(() => !cancelled && setStatus(NO_STATUS));
        return () => {
            cancelled = true;
        };
    }, [key, profiles, version]);
    return status;
};

export const useCanEncrypt = () => {
    const [canEncrypt, setCanEncrypt] = useState(false);
    useEffect(() => {
        desktopBridge?.connections
            ?.canEncrypt()
            .then(setCanEncrypt)
            .catch(() => setCanEncrypt(false));
    }, []);
    return canEncrypt;
};

const LEGACY_SECRETS_PREFIX = 'chartdb-desktop-secrets-';
const LEGACY_PROFILES_PREFIX = 'chartdb-desktop-connections-';

/**
 * 2.x kept password ciphertext in the renderer's storage. Hand it to the
 * main process once and drop what it accepted.
 */
export const migrateLegacyConnectionSecrets = async () => {
    const bridge = desktopBridge?.connections;
    if (!bridge) return;
    const entries: { scope: string; id: string; cipher: string }[] = [];
    const keys = Array.from({ length: localStorage.length }, (_, i) =>
        localStorage.key(i)
    ).filter((k): k is string => !!k);
    keys.forEach((key) => {
        if (key.startsWith(LEGACY_SECRETS_PREFIX)) {
            const projectId = key.slice(LEGACY_SECRETS_PREFIX.length);
            const secrets = readJson<Record<string, unknown>>(key, {});
            Object.entries(secrets).forEach(([id, cipher]) => {
                if (typeof cipher === 'string' && cipher) {
                    entries.push({ scope: `project-${projectId}`, id, cipher });
                }
            });
        } else if (key.startsWith(LEGACY_PROFILES_PREFIX)) {
            const type = key.slice(LEGACY_PROFILES_PREFIX.length);
            const list = readJson<unknown>(key, []);
            if (!Array.isArray(list)) return;
            list.forEach((p) => {
                if (p && typeof p.id === 'string' && p.encryptedPassword) {
                    entries.push({
                        scope: `local-${type}`,
                        id: p.id,
                        cipher: String(p.encryptedPassword),
                    });
                }
            });
        }
    });
    if (!entries.length) return;
    const held = new Set(await bridge.importLegacy(entries));
    keys.forEach((key) => {
        if (key.startsWith(LEGACY_SECRETS_PREFIX)) {
            const projectId = key.slice(LEGACY_SECRETS_PREFIX.length);
            const secrets = readJson<Record<string, unknown>>(key, {});
            const left = Object.fromEntries(
                Object.entries(secrets).filter(
                    ([id]) => !held.has(`project-${projectId}/${id}`)
                )
            );
            if (Object.keys(left).length) {
                localStorage.setItem(key, JSON.stringify(left));
            } else {
                localStorage.removeItem(key);
            }
        } else if (key.startsWith(LEGACY_PROFILES_PREFIX)) {
            const type = key.slice(LEGACY_PROFILES_PREFIX.length);
            const list = readJson<unknown>(key, []);
            if (!Array.isArray(list)) return;
            localStorage.setItem(
                key,
                JSON.stringify(
                    list.map((p) =>
                        p && held.has(`local-${type}/${p.id}`)
                            ? { ...p, encryptedPassword: undefined }
                            : p
                    )
                )
            );
        }
    });
    notifyConnectionStatus();
};

const sameTarget = (a: ConnectionProfile, b: ConnectionProfile) =>
    a.host.trim().toLowerCase() === b.host.trim().toLowerCase() &&
    String(a.port ?? '') === String(b.port ?? '') &&
    (a.user ?? '') === (b.user ?? '') &&
    (a.database ?? '') === (b.database ?? '');

/** Connections saved on this machine that the open project lacks. */
export const listJoinableLocalProfiles = (databaseType: DatabaseType) => {
    const project = getProjectState()?.project;
    if (!project) return [];
    return loadLocalProfiles(databaseType).filter(
        (local) => !project.connections.some((c) => sameTarget(c, local))
    );
};

const offeredKey = (projectId: string) =>
    `chartdb-local-connections-offered-${projectId}`;

/** Local connections already offered for this project, added or not. */
export const getOfferedLocalIds = (): string[] => {
    const project = getProjectState()?.project;
    return project ? readJson<string[]>(offeredKey(project.id), []) : [];
};

export const markLocalProfilesOffered = (ids: string[]) => {
    const project = getProjectState()?.project;
    if (!project || !ids.length) return;
    const next = Array.from(new Set([...getOfferedLocalIds(), ...ids]));
    localStorage.setItem(offeredKey(project.id), JSON.stringify(next));
};

/** Copies local connections into the project, with their saved passwords. */
export const addLocalProfilesToProject = async (
    databaseType: DatabaseType,
    locals: ConnectionProfile[]
) => {
    const added: ConnectionProfile[] = [];
    for (const local of locals) {
        const taken = new Set(
            loadProfiles(databaseType).map((p) => p.name.trim().toLowerCase())
        );
        let name = local.name.trim();
        for (let n = 1; taken.has(name.toLowerCase()); n++) {
            name = `${local.name.trim()}（本机${n > 1 ? n : ''}）`;
        }
        const saved = saveProfile(databaseType, {
            ...toProjectConnection(local),
            id: undefined,
            name,
        });
        await desktopBridge?.connections?.copyPassword(
            localConnectionRef(databaseType, local.id),
            connectionRef(databaseType, saved.id)
        );
        added.push(saved);
    }
    markLocalProfilesOffered(locals.map((p) => p.id));
    notifyConnectionStatus();
    return added;
};

let autoConnectId: string | undefined;

/** The next direct-connect panel reads this connection without a click. */
export const requestAutoConnect = (id: string | undefined) => {
    autoConnectId = id;
};

export const takeAutoConnect = (id: string) => {
    if (!id || autoConnectId !== id) return false;
    autoConnectId = undefined;
    return true;
};

/** Strips Electron's IPC wrapper from error messages. */
export const cleanIpcError = (error: unknown) =>
    ((error as Error)?.message ?? String(error)).replace(
        /^Error invoking remote method '[^']+': (Error: )?/,
        ''
    );

/** Production connections get an extra warning before running DDL. */
export const isProductionProfile = (profile?: ConnectionProfile) =>
    !!profile && toProjectConnection(profile).env === 'prod';

/** For a connection being typed in, before it has an environment. */
export const looksLikeProduction = (name?: string) =>
    guessConnectionEnv(name) === 'prod';
