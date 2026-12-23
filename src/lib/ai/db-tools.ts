import { DatabaseType } from '@/lib/domain/database-type';
import {
    desktopBridge,
    type AiConnectionOptions,
    type AiQueryTarget,
    type CatalogItem,
    type CatalogRef,
} from '@/lib/desktop/desktop-bridge';
import {
    cleanIpcError,
    connectionGuard,
    connectionRef,
    loadProfiles,
    profileToConnection,
    type ConnectionProfile,
} from '@/lib/desktop/connection-profiles';
import { toProjectConnection } from '@/lib/desktop/project/project-file';
import { oracleDefaultSchema, oracleName } from '@/lib/desktop/query/sql-ident';
import type { AiToolResult } from './ai-tools';
import { planToText } from './plan-text';

export interface AiConnection {
    profile: ConnectionProfile;
    options: AiConnectionOptions;
}

// 有模式这一层的数据库；没写模式时 PostgreSQL 用 public，SQL Server 用 dbo。
const hasSchemas = (type: DatabaseType) =>
    type === DatabaseType.POSTGRESQL ||
    type === DatabaseType.COCKROACHDB ||
    type === DatabaseType.SQL_SERVER;
const defaultSchema = (type: DatabaseType) =>
    type === DatabaseType.SQL_SERVER ? 'dbo' : 'public';

/** 本项目的连接，分成允许和没允许 AI 使用的；授权以主进程的核对结果为准。 */
export const aiConnections = async (databaseType: DatabaseType) => {
    const profiles = loadProfiles(databaseType);
    const bridge = desktopBridge?.connections;
    if (!bridge || !profiles.length) {
        return { allowed: [] as AiConnection[], blocked: profiles.length };
    }
    const { scope } = connectionRef(databaseType, profiles[0].id);
    const status = await bridge.status(
        scope,
        profiles.map((p) => ({ id: p.id, ...connectionGuard(p) }))
    );
    const allowed = profiles.flatMap((profile): AiConnection[] => {
        const own = status[profile.id];
        return own?.ai ? [{ profile, options: own.aiOptions }] : [];
    });
    return { allowed, blocked: profiles.length - allowed.length };
};

/** 按连接名找允许 AI 使用的连接，找不到时给出模型能看懂的原因。 */
export const findAiConnection = async (
    databaseType: DatabaseType,
    name: unknown
): Promise<AiConnection | { error: string }> => {
    const wanted = typeof name === 'string' ? name.trim().toLowerCase() : '';
    if (!wanted)
        return { error: 'connection 不能为空，请先调用 list_connections' };
    const { allowed } = await aiConnections(databaseType);
    const hit = allowed.find(
        (c) => c.profile.name.trim().toLowerCase() === wanted
    );
    if (hit) return hit;
    const exists = loadProfiles(databaseType).some(
        (p) => p.name.trim().toLowerCase() === wanted
    );
    return {
        error: exists
            ? `连接「${String(name)}」没有允许 AI 使用，请用户在“数据库”页的连接设置里勾选“允许 AI 使用”`
            : `没有名为「${String(name)}」的可用连接，请先调用 list_connections`,
    };
};

export const aiQueryTarget = (
    databaseType: DatabaseType,
    profile: ConnectionProfile
): AiQueryTarget => {
    const p = toProjectConnection(profile);
    return {
        databaseType,
        connection: profileToConnection(databaseType, profile),
        guard: { env: p.env, readOnly: p.readOnly },
    };
};

export const listConnectionsTool = async (
    databaseType: DatabaseType
): Promise<AiToolResult> => {
    const { allowed, blocked } = await aiConnections(databaseType);
    const connections = allowed.map(({ profile, options }) => {
        const p = toProjectConnection(profile);
        return {
            name: p.name,
            databaseType,
            env: p.env,
            readOnly: p.readOnly || p.env === 'prod',
            database: p.database || undefined,
            sendsRows:
                options.sampleRows > 0
                    ? `查询结果带前 ${options.sampleRows} 行`
                    : '查询结果不带行数据',
            autoRun: options.autoRun || undefined,
        };
    });
    return {
        text: JSON.stringify({
            connections,
            ...(blocked
                ? {
                      notAllowed: blocked,
                      note: `还有 ${blocked} 个连接没有允许 AI 使用，需要时请用户在“数据库”页的连接设置里勾选`,
                  }
                : {}),
        }),
    };
};

const SCHEMA_TTL_MS = 10 * 60 * 1000;
const MAX_OBJECTS = 500;
const schemaCache = new Map<string, { at: number; items: CatalogItem[] }>();

export const clearSchemaCache = () => schemaCache.clear();

const loadNode = async (
    target: AiQueryTarget,
    profileId: string,
    node: CatalogRef,
    refresh: boolean
) => {
    const bridge = desktopBridge?.aiQuery;
    if (!bridge) throw new Error('当前环境不能连接数据库');
    const key = `${profileId}|${JSON.stringify(node)}`;
    const cached = schemaCache.get(key);
    if (!refresh && cached && Date.now() - cached.at < SCHEMA_TTL_MS) {
        return cached.items;
    }
    const items = await bridge.schema({ ...target, node });
    schemaCache.set(key, { at: Date.now(), items });
    return items;
};

const describeObjects = (items: CatalogItem[]) => ({
    objects: items.slice(0, MAX_OBJECTS).map((i) => ({
        name: i.name,
        kind: i.kind,
        comment: i.comment || undefined,
        rows: i.rows,
        engine: i.kind === 'table' ? i.detail || undefined : undefined,
    })),
    ...(items.length > MAX_OBJECTS ? { truncated: items.length } : {}),
});

/** 表名拆成库、模式和表：PostgreSQL 的 a.b 是模式.表，其他数据库是库.表。 */
export const splitTableName = (
    databaseType: DatabaseType,
    raw: string,
    defaults: { database?: string; schema?: string }
) => {
    const oracle = databaseType === DatabaseType.ORACLE;
    const parts = raw
        .split('.')
        .map((p) => p.trim())
        .map((p) =>
            /^["`]/.test(p)
                ? p.replace(/^["`]|["`]$/g, '')
                : oracle
                  ? oracleName(p)
                  : p
        )
        .filter(Boolean);
    const name = parts.pop() ?? '';
    if (hasSchemas(databaseType)) {
        const schema =
            parts.pop() ?? defaults.schema ?? defaultSchema(databaseType);
        return { database: parts.pop() ?? defaults.database, schema, name };
    }
    return { database: parts.pop() ?? defaults.database, name };
};

/** 看一条语句的执行计划；只取计划不执行，写语句也不会改数据。 */
export const explainQueryTool = async (
    databaseType: DatabaseType,
    args: Record<string, unknown>
): Promise<AiToolResult> => {
    const bridge = desktopBridge?.aiQuery;
    if (!bridge) return { text: '当前环境不能连接数据库', isError: true };
    const sql = typeof args.sql === 'string' ? args.sql.trim() : '';
    if (!sql) return { text: 'sql 不能为空', isError: true };
    const found = await findAiConnection(databaseType, args.connection);
    if ('error' in found) return { text: found.error, isError: true };
    try {
        const result = await bridge.explain({
            ...aiQueryTarget(databaseType, found.profile),
            sql,
        });
        return {
            text: planToText(result),
            ...(result.error ? { isError: true } : {}),
        };
    } catch (error) {
        return { text: cleanIpcError(error), isError: true };
    }
};

export const getDbSchemaTool = async (
    databaseType: DatabaseType,
    args: Record<string, unknown>
): Promise<AiToolResult> => {
    const found = await findAiConnection(databaseType, args.connection);
    if ('error' in found) return { text: found.error, isError: true };
    const { profile } = found;
    const target = aiQueryTarget(databaseType, profile);
    const refresh = args.refresh === true;
    const text = (v: unknown) =>
        typeof v === 'string' && v.trim() ? v.trim() : undefined;
    // Oracle 对象树第一层是模式：传 database 或 schema 都指模式，不传时是登录用户的模式。
    const oracle = databaseType === DatabaseType.ORACLE;
    const oracleSchema = text(args.database) ?? text(args.schema);
    const defaultDatabase = oracle
        ? oracleDefaultSchema(profile.user) || undefined
        : profile.database || undefined;
    const database = oracle
        ? oracleSchema
            ? oracleName(oracleSchema)
            : defaultDatabase
        : (text(args.database) ?? defaultDatabase);
    const schema = oracle ? undefined : text(args.schema);
    const tables = Array.isArray(args.tables)
        ? args.tables.filter((t): t is string => typeof t === 'string')
        : [];
    const load = (node: CatalogRef) =>
        loadNode(target, profile.id, node, refresh);
    try {
        if (tables.length) {
            const result = await Promise.all(
                tables.slice(0, 20).map(async (raw) => {
                    const ref = splitTableName(databaseType, raw, {
                        database,
                        schema,
                    });
                    try {
                        const items = await load({ kind: 'table', ...ref });
                        if (!items.length) {
                            return {
                                table: raw,
                                error: '找不到这张表或没有列',
                            };
                        }
                        return {
                            table: raw,
                            columns: items
                                .filter((i) => i.kind === 'column')
                                .map((c) => ({
                                    name: c.name,
                                    type: c.detail,
                                    notNull: c.notNull || undefined,
                                    primaryKey: c.primaryKey || undefined,
                                    comment: c.comment || undefined,
                                })),
                            indexes: items
                                .filter((i) => i.kind === 'index')
                                .map((i) => ({
                                    name: i.name,
                                    columns: i.detail,
                                    unique: i.unique || undefined,
                                })),
                        };
                    } catch (error) {
                        return { table: raw, error: cleanIpcError(error) };
                    }
                })
            );
            return { text: JSON.stringify({ tables: result }) };
        }
        if (schema && hasSchemas(databaseType)) {
            const items = await load({ kind: 'schema', database, schema });
            return {
                text: JSON.stringify({
                    database,
                    schema,
                    ...describeObjects(items),
                }),
            };
        }
        if (text(args.database) || (oracle && oracleSchema)) {
            const items = await load({ kind: 'database', database });
            return {
                text: JSON.stringify(
                    hasSchemas(databaseType)
                        ? {
                              database,
                              schemas: items.map((i) => i.name),
                              hint: '再传 schema 列出表和视图',
                          }
                        : { database, ...describeObjects(items) }
                ),
            };
        }
        const items = await load({ kind: 'connection' });
        return {
            text: JSON.stringify({
                databases: items.map((i) => i.name),
                defaultDatabase,
            }),
        };
    } catch (error) {
        return { text: cleanIpcError(error), isError: true };
    }
};
