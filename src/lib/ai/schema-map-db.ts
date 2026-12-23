import { useSyncExternalStore } from 'react';
import { DatabaseType } from '@/lib/domain/database-type';
import type { Diagram } from '@/lib/domain/diagram';
import type { DBTable } from '@/lib/domain/db-table';
import { desktopBridge, type CatalogItem } from '@/lib/desktop/desktop-bridge';
import { cleanIpcError } from '@/lib/desktop/connection-profiles';
import { toProjectConnection } from '@/lib/desktop/project/project-file';
import {
    getProjectAi,
    getProjectState,
} from '@/lib/desktop/project/project-store';
import { compareSchemas, displayFieldType } from '@/lib/desktop/schema-compare';
import { loadDatabaseMetadata } from '@/lib/data/import-metadata/metadata-types/database-metadata';
import { loadFromDatabaseMetadata } from '@/lib/data/import-metadata/import';
import { aiConnections, aiQueryTarget, type AiConnection } from './db-tools';
import { tableKey } from './schema-map';
import { oracleDefaultSchema } from '@/lib/desktop/query/sql-ident';

const STATE_PREFIX = 'dbdraft-schema-map-db:';
const INTERVAL_KEY = 'dbdraft-schema-map-db-interval';
export const DEFAULT_CHECK_HOURS = 24;
/** 定时器的上限约 24 天，这里限制在一周。 */
export const MAX_CHECK_HOURS = 168;
/** 重新打开或刷新窗口时，这么近检查过就不再查。 */
const RECHECK_GAP_MS = 10 * 60 * 1000;
const MAX_CONNECTIONS = 5;
const MAX_SCHEMAS = 10;
const MAX_DIFF_TABLES = 200;
const MAX_DIFF_FIELDS = 20;
/** 本机最多保留这么多个项目的检查结果。 */
const MAX_PROJECT_STATES = 20;

export interface MapDbTable {
    rows?: string;
    engine?: string;
    sortingKey?: string;
    partitionKey?: string;
}

export interface MapDbTableDiff {
    table: string;
    /** 设计里有、库里没有的字段 */
    designOnly: string[];
    /** 库里有、设计里没有的字段 */
    dbOnly: string[];
    /** 两边都有但不一样的字段，带说明 */
    changed: string[];
}

export interface MapDbDiff {
    designOnlyTables: string[];
    dbOnlyTables: string[];
    tables: MapDbTableDiff[];
    truncated?: boolean;
}

export interface MapDbCheck {
    connectionId: string;
    connection: string;
    env?: string;
    checkedAt: string;
    error?: string;
    tables: Record<string, MapDbTable>;
    diff?: MapDbDiff;
}

export interface MapDbState {
    checkedAt?: string;
    checks: MapDbCheck[];
}

// 有模式这一层的数据库；没写模式时 PostgreSQL 用 public，SQL Server 用 dbo。
const hasSchemas = (type: DatabaseType) =>
    type === DatabaseType.POSTGRESQL ||
    type === DatabaseType.COCKROACHDB ||
    type === DatabaseType.SQL_SERVER;
const defaultSchema = (type: DatabaseType) =>
    type === DatabaseType.SQL_SERVER ? 'dbo' : 'public';

export const rowMagnitude = (rows?: number) => {
    if (rows === undefined || !Number.isFinite(rows) || rows < 0) {
        return undefined;
    }
    if (rows < 1000) return '千行以下';
    if (rows < 1e4) return '千级';
    if (rows < 1e5) return '万级';
    if (rows < 1e6) return '十万级';
    if (rows < 1e7) return '百万级';
    if (rows < 1e8) return '千万级';
    return '亿级以上';
};

export const getCheckHours = () => {
    const raw = localStorage.getItem(INTERVAL_KEY);
    const hours = raw === null ? DEFAULT_CHECK_HOURS : Number(raw);
    return Number.isFinite(hours) && hours >= 0
        ? Math.min(hours, MAX_CHECK_HOURS)
        : DEFAULT_CHECK_HOURS;
};

export const setCheckHours = (hours: number) => {
    const clamped = Math.min(MAX_CHECK_HOURS, Math.max(0, hours));
    localStorage.setItem(INTERVAL_KEY, String(clamped));
    notify();
};

export const loadDbState = (projectId: string): MapDbState => {
    try {
        const raw = localStorage.getItem(STATE_PREFIX + projectId);
        const data = raw ? (JSON.parse(raw) as MapDbState) : undefined;
        return Array.isArray(data?.checks) ? data : { checks: [] };
    } catch {
        return { checks: [] };
    }
};

/** 删掉最久没检查的项目，只留 keep 个。 */
const pruneDbStates = (keep: number) => {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(STATE_PREFIX)) keys.push(key);
    }
    if (keys.length <= keep) return;
    const checkedAt = (key: string) => {
        try {
            const time = Date.parse(
                JSON.parse(localStorage.getItem(key) ?? '{}').checkedAt ?? ''
            );
            return Number.isFinite(time) ? time : 0;
        } catch {
            return 0;
        }
    };
    keys.map((key) => [key, checkedAt(key)] as const)
        .sort((a, b) => b[1] - a[1])
        .slice(keep)
        .forEach(([key]) => localStorage.removeItem(key));
};

const saveDbState = (projectId: string, state: MapDbState) => {
    const key = STATE_PREFIX + projectId;
    const text = JSON.stringify(state);
    try {
        localStorage.setItem(key, text);
        pruneDbStates(MAX_PROJECT_STATES);
    } catch {
        try {
            // 本机存储满了：只留当前项目再试一次。
            localStorage.removeItem(key);
            pruneDbStates(0);
            localStorage.setItem(key, text);
        } catch (error) {
            console.warn('保存库表地图的检查结果失败', error);
        }
    }
};

const take = <T>(list: T[], max: number) => list.slice(0, max);

/** 设计与真实库的差异，只保留写 SQL 时用得上的：缺表、缺字段、类型等不同。 */
export const summarizeDiff = (design: Diagram, db: Diagram): MapDbDiff => {
    const designSchemas = new Set(
        (design.tables ?? []).map((t) => t.schema ?? '')
    );
    const comparison = compareSchemas({
        design,
        db,
        ignoreComments: true,
        ignoreDefaults: true,
        ignoreIndexes: true,
    });
    const type = design.databaseType;
    const tables: MapDbTableDiff[] = comparison.tablePairs.flatMap((pair) => {
        const changed = pair.fieldPairs
            .filter((p) => p.changes.length)
            .map((p) =>
                p.changes.includes('type')
                    ? `${p.design.name}：设计 ${displayFieldType(p.design, type)}，库里 ${displayFieldType(p.db, type)}`
                    : `${p.design.name}：${p.changes
                          .map((c) => CHANGE_LABEL[c])
                          .join('、')}不同`
            );
        if (
            !changed.length &&
            !pair.designOnlyFields.length &&
            !pair.dbOnlyFields.length
        ) {
            return [];
        }
        return [
            {
                table: tableKey(pair.design),
                designOnly: take(
                    pair.designOnlyFields.map((f) => f.name),
                    MAX_DIFF_FIELDS
                ),
                dbOnly: take(
                    pair.dbOnlyFields.map((f) => f.name),
                    MAX_DIFF_FIELDS
                ),
                changed: take(changed, MAX_DIFF_FIELDS),
            },
        ];
    });
    const dbOnly = comparison.dbOnlyTables.filter(
        (t) => !hasSchemas(type) || designSchemas.has(t.schema ?? '')
    );
    const total =
        tables.length + comparison.designOnlyTables.length + dbOnly.length;
    return {
        designOnlyTables: take(
            comparison.designOnlyTables.map(tableKey),
            MAX_DIFF_TABLES
        ),
        dbOnlyTables: take(dbOnly.map(tableKey), MAX_DIFF_TABLES),
        tables: take(tables, MAX_DIFF_TABLES),
        ...(total > MAX_DIFF_TABLES * 3 ||
        tables.length > MAX_DIFF_TABLES ||
        dbOnly.length > MAX_DIFF_TABLES ||
        comparison.designOnlyTables.length > MAX_DIFF_TABLES
            ? { truncated: true }
            : {}),
    };
};

const CHANGE_LABEL = {
    type: '类型',
    nullable: '可空',
    default: '默认值',
    comments: '注释',
    primaryKey: '主键',
    unique: '唯一',
} as const;

const tableInfo = (item: CatalogItem): MapDbTable => ({
    ...(rowMagnitude(item.rows) ? { rows: rowMagnitude(item.rows) } : {}),
    ...(item.detail ? { engine: item.detail } : {}),
    ...(item.sortingKey ? { sortingKey: item.sortingKey } : {}),
    ...(item.partitionKey ? { partitionKey: item.partitionKey } : {}),
});

/** 把目录里的行数和引擎对到关系图的表上。 */
export const matchCatalog = (
    design: DBTable[],
    databaseType: DatabaseType,
    catalogs: { database?: string; schema?: string; items: CatalogItem[] }[]
) => {
    const result: Record<string, MapDbTable> = {};
    for (const table of design) {
        const catalog = catalogs.find((c) =>
            hasSchemas(databaseType)
                ? c.schema === (table.schema ?? defaultSchema(databaseType))
                : !table.schema || table.schema === c.database
        );
        const lower = table.name.toLowerCase();
        const item = catalog?.items.find(
            (i) =>
                i.kind === 'table' &&
                (i.name === table.name || i.name.toLowerCase() === lower)
        );
        if (!item) continue;
        const info = tableInfo(item);
        if (Object.keys(info).length) result[tableKey(table)] = info;
    }
    return result;
};

const checkConnection = async (
    { profile }: AiConnection,
    diagram: Diagram,
    query: string
): Promise<MapDbCheck> => {
    const databaseType = diagram.databaseType;
    const project = toProjectConnection(profile);
    const base = {
        connectionId: profile.id,
        connection: project.name,
        ...(project.env ? { env: project.env } : {}),
        checkedAt: new Date().toISOString(),
    };
    const bridge = desktopBridge;
    if (!bridge?.aiQuery) throw new Error('当前环境不能连接数据库');
    try {
        const target = aiQueryTarget(databaseType, profile);
        const raw = await bridge.fetchMetadata({
            databaseType,
            connection: target.connection,
            query,
        });
        const metadata = loadDatabaseMetadata(raw);
        const db = await loadFromDatabaseMetadata({
            databaseType,
            databaseMetadata: metadata,
            databaseEdition: diagram.databaseEdition,
        });
        const design = diagram.tables ?? [];
        const database = profile.database || metadata.database_name;
        const nodes = hasSchemas(databaseType)
            ? [
                  ...new Set(
                      design.map((t) => t.schema ?? defaultSchema(databaseType))
                  ),
              ]
                  .slice(0, MAX_SCHEMAS)
                  .map((schema) => ({
                      kind: 'schema' as const,
                      database,
                      schema,
                  }))
            : databaseType === DatabaseType.ORACLE
              ? // Oracle 的第一层是模式：按设计里各表的模式读，没写模式的是登录用户的模式。
                [
                    ...new Set(
                        design.map(
                            (t) => t.schema ?? oracleDefaultSchema(profile.user)
                        )
                    ),
                ]
                    .filter(Boolean)
                    .slice(0, MAX_SCHEMAS)
                    .map((schema) => ({
                        kind: 'database' as const,
                        database: schema,
                    }))
              : database
                ? [{ kind: 'database' as const, database }]
                : [];
        const catalogs = await Promise.all(
            nodes.map(async (node) => ({
                ...node,
                items: await bridge.aiQuery!.schema({ ...target, node }),
            }))
        );
        return {
            ...base,
            tables: matchCatalog(design, databaseType, catalogs),
            diff: summarizeDiff(diagram, db),
        };
    } catch (error) {
        return { ...base, error: cleanIpcError(error), tables: {} };
    }
};

const listeners = new Set<() => void>();
const running = new Set<string>();
let version = 0;
const notify = () => {
    version++;
    listeners.forEach((l) => l());
};

export const isDbCheckRunning = (projectId: string) => running.has(projectId);

/** 订阅检查结果和进行状态的变化，返回值只用来触发重新渲染。 */
export const useDbCheckVersion = () =>
    useSyncExternalStore(
        (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        () => version
    );

/** 是否到了该检查的时候：关闭了定时检查、或刚检查过就不查。 */
export const dbCheckDue = (projectId: string, now = Date.now()) => {
    if (getCheckHours() <= 0) return false;
    const last = Date.parse(loadDbState(projectId).checkedAt ?? '');
    return !Number.isFinite(last) || now - last >= RECHECK_GAP_MS;
};

/**
 * 检查允许 AI 使用的连接对应的真实库：设计与库的差异、行数量级、ClickHouse 的引擎和键。
 * 结果只存在本机，不写进项目文件。
 */
export const checkDatabases = async ({
    projectId,
    diagram,
}: {
    projectId: string;
    diagram: Diagram;
}) => {
    if (running.has(projectId) || !getProjectAi()?.enabled) return;
    const scripts = (await import('@/lib/data/import-metadata/scripts/scripts'))
        .importMetadataScripts;
    const query =
        scripts[diagram.databaseType]?.({
            databaseEdition: diagram.databaseEdition,
        }) ?? '';
    if (!query || !desktopBridge?.fetchMetadata) return;
    running.add(projectId);
    notify();
    try {
        const { allowed } = await aiConnections(diagram.databaseType);
        const checks: MapDbCheck[] = [];
        for (const conn of allowed.slice(0, MAX_CONNECTIONS)) {
            if (getProjectState()?.project.id !== projectId) return;
            checks.push(await checkConnection(conn, diagram, query));
        }
        if (getProjectState()?.project.id !== projectId) return;
        saveDbState(projectId, {
            checkedAt: new Date().toISOString(),
            checks,
        });
    } finally {
        running.delete(projectId);
        notify();
    }
};
