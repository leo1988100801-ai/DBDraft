import type { DatabaseType } from '@/lib/domain/database-type';
import { generateId } from '@/lib/utils';
import type { DatabaseConnection } from './desktop-bridge';
import { useMemo } from 'react';
import {
    getProjectState,
    updateProjectConnections,
    useProject,
} from './project/project-store';

export interface ConnectionProfile extends Omit<
    DatabaseConnection,
    'password'
> {
    id: string;
    name: string;
    /** base64 ciphertext from the OS keychain; absent when not remembered */
    encryptedPassword?: string;
}

// Inside a project the connection list lives in the project file, while the
// remembered (encrypted) passwords stay on this machine only.
const scope = (databaseType: DatabaseType) => {
    const project = getProjectState()?.project;
    return project ? `project-${project.id}` : databaseType;
};

const profilesKey = (databaseType: DatabaseType) =>
    `chartdb-desktop-connections-${databaseType}`;
const lastUsedKey = (databaseType: DatabaseType) =>
    `chartdb-desktop-connection-last-${scope(databaseType)}`;
const secretsKey = (projectId: string) =>
    `chartdb-desktop-secrets-${projectId}`;

const readJson = <T>(key: string, fallback: T): T => {
    try {
        const raw = localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
        return fallback;
    }
};

const readSecrets = (projectId: string) =>
    readJson<Record<string, string>>(secretsKey(projectId), {});

const writeSecrets = (projectId: string, secrets: Record<string, string>) =>
    localStorage.setItem(secretsKey(projectId), JSON.stringify(secrets));

export const loadProfiles = (
    databaseType: DatabaseType
): ConnectionProfile[] => {
    const project = getProjectState()?.project;
    if (project) {
        const secrets = readSecrets(project.id);
        return project.connections.map((connection) => ({
            ...connection,
            encryptedPassword: secrets[connection.id],
        }));
    }
    const list = readJson<ConnectionProfile[]>(profilesKey(databaseType), []);
    return Array.isArray(list)
        ? list.filter((p) => p && typeof p.id === 'string')
        : [];
};

const writeProfiles = (
    databaseType: DatabaseType,
    profiles: ConnectionProfile[]
) => {
    const project = getProjectState()?.project;
    if (!project) {
        localStorage.setItem(
            profilesKey(databaseType),
            JSON.stringify(profiles)
        );
        return;
    }
    const secrets: Record<string, string> = {};
    profiles.forEach((p) => {
        if (p.encryptedPassword) secrets[p.id] = p.encryptedPassword;
    });
    writeSecrets(project.id, secrets);
    updateProjectConnections(() =>
        profiles.map((p) => ({
            id: p.id,
            name: p.name,
            host: p.host,
            port: p.port,
            user: p.user,
            database: p.database,
            ssl: p.ssl,
        }))
    );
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
    const saved: ConnectionProfile = {
        ...profile,
        name: profile.name.trim(),
        id: existing?.id ?? profile.id ?? generateId(),
    };
    writeProfiles(
        databaseType,
        existing
            ? profiles.map((p) => (p.id === existing.id ? saved : p))
            : [...profiles, saved]
    );
    return saved;
};

export const deleteProfile = (databaseType: DatabaseType, id: string) => {
    writeProfiles(
        databaseType,
        loadProfiles(databaseType).filter((p) => p.id !== id)
    );
    if (getLastUsedProfileId(databaseType) === id) {
        localStorage.removeItem(lastUsedKey(databaseType));
    }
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

/** Strips Electron's IPC wrapper from error messages. */
export const cleanIpcError = (error: unknown) =>
    ((error as Error)?.message ?? String(error)).replace(
        /^Error invoking remote method '[^']+': (Error: )?/,
        ''
    );

/** Production-looking names get an extra warning before running DDL. */
export const looksLikeProduction = (name?: string) =>
    !!name && /prod|prd|生产|正式|线上/i.test(name);
