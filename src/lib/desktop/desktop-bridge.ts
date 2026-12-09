import { DatabaseType } from '@/lib/domain/database-type';
import type { AiBridge } from '@/lib/ai/ai-bridge';

export interface DatabaseConnection {
    /** Saved connection name, e.g. dev / uat / prod */
    name?: string;
    host: string;
    port?: number | string;
    user?: string;
    password?: string;
    database?: string;
    ssl?: boolean;
    /** A saved connection; main fills in its password when none is given */
    ref?: ConnectionRef;
}

export interface ConnectionRef {
    scope: string;
    id: string;
}

export interface ConnectionGrants {
    ai: boolean;
    cli: boolean;
}

/** Where a connection points and how strict it is, as a grant was given. */
export interface ConnectionGuard {
    env: string;
    readOnly: boolean;
    host: string;
    port?: number | string;
    user?: string;
    database?: string;
}

export interface ConnectionLocalStatus extends ConnectionGrants {
    hasPassword: boolean;
    /** The project file changed since the grants were given; they are off */
    stale: boolean;
}

export interface ConnectionSecretsBridge {
    canEncrypt: () => Promise<boolean>;
    /** An empty password clears the saved one */
    setPassword: (scope: string, id: string, plain: string) => Promise<boolean>;
    copyPassword: (from: ConnectionRef, to: ConnectionRef) => Promise<boolean>;
    /** Forgets the password and the grants */
    remove: (scope: string, id: string) => Promise<boolean>;
    setGrants: (
        scope: string,
        id: string,
        grants: ConnectionGrants,
        guard: ConnectionGuard
    ) => Promise<boolean>;
    status: (
        scope: string,
        connections: (ConnectionGuard & { id: string })[]
    ) => Promise<Record<string, ConnectionLocalStatus>>;
    /** Resolves to the `scope/id` keys the store now holds */
    importLegacy: (
        entries: { scope: string; id: string; cipher: string }[]
    ) => Promise<string[]>;
}

export interface StatementResult {
    status: 'ok' | 'error' | 'skipped';
    ms?: number;
    error?: string;
}

export interface DesktopBridge {
    fetchMetadata: (request: {
        databaseType: DatabaseType;
        connection: DatabaseConnection;
        query: string;
    }) => Promise<string>;
    executeStatements: (request: {
        databaseType: DatabaseType;
        connection: DatabaseConnection;
        statements: string[];
    }) => Promise<{
        results: StatementResult[];
        failed: boolean;
        rolledBack?: boolean;
    }>;
    connections?: ConnectionSecretsBridge;
    projects?: ProjectFilesBridge;
    ai?: AiBridge;
}

export interface RecentProject {
    path: string;
    name?: string;
    databaseType?: DatabaseType;
    tableCount?: number;
    openedAt?: string;
    exists?: boolean;
}

export interface ProjectFilesBridge {
    /** Shows a save dialog; resolves to the chosen .chartdb path or null */
    chooseNewPath: (suggestedName: string) => Promise<string | null>;
    chooseOpen: () => Promise<string | null>;
    read: (path: string) => Promise<string>;
    write: (
        path: string,
        content: string
    ) => Promise<{ path: string; savedAt: string }>;
    recent: () => Promise<RecentProject[]>;
    removeRecent: (path: string) => Promise<boolean>;
    reveal: (path: string) => Promise<boolean>;
    /** A .chartdb path the app was launched with, consumed once */
    takePendingOpen: () => Promise<string | null>;
    onOpenRequest: (listener: (path: string) => void) => () => void;
    /** Main asks the renderer to flush pending saves before closing */
    setFlushHandler: (handler: (() => Promise<void>) | null) => void;
}

export const desktopBridge: DesktopBridge | undefined =
    typeof window !== 'undefined' ? window.chartdbDesktop : undefined;

export const directConnectDefaults: Partial<
    Record<DatabaseType, { port: number; user: string; database: string }>
> = {
    [DatabaseType.POSTGRESQL]: {
        port: 5432,
        user: 'postgres',
        database: 'postgres',
    },
    [DatabaseType.COCKROACHDB]: {
        port: 26257,
        user: 'root',
        database: 'defaultdb',
    },
    [DatabaseType.MYSQL]: { port: 3306, user: 'root', database: '' },
    [DatabaseType.MARIADB]: { port: 3306, user: 'root', database: '' },
    [DatabaseType.CLICKHOUSE]: {
        port: 8123,
        user: 'default',
        database: 'default',
    },
};

export const supportsDirectConnect = (databaseType: DatabaseType): boolean =>
    !!desktopBridge && databaseType in directConnectDefaults;
