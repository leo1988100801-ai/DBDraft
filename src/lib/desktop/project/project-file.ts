import { diagramSchema, type Diagram } from '@/lib/domain/diagram';
import type { DatabaseType } from '@/lib/domain/database-type';
import { INDEX_TYPES } from '@/lib/domain/db-index';
import { generateDiagramId, generateId } from '@/lib/utils';
import type { ConnectionProfile } from '../connection-profiles';
import type { SshTunnelConfig } from '../desktop-bridge';
import { APP_NAME, PROJECT_EXT } from '@/lib/brand';
import {
    guessConnectionEnv,
    isConnectionEnv,
    type ConnectionEnv,
} from '../connection-env';

export const PROJECT_FORMAT = 'dbdraft-project';
const LEGACY_PROJECT_FORMATS = ['biaomo-project', 'chartdb-project'];
export const PROJECT_VERSION = 1;

/** A connection as stored in the project file: never contains a password. */
export type ProjectConnection = Omit<
    ConnectionProfile,
    'encryptedPassword' | 'env' | 'readOnly'
> & {
    env: ConnectionEnv;
    readOnly: boolean;
};

export interface ProjectUiState {
    tableGroups?: {
        extraGroups: string[];
        collapsed: string[];
        comments?: Record<string, string>;
    };
    erViews?: {
        id: string;
        name: string;
        kind: 'logical' | 'physical';
        tableIds: string[];
        createdAt: number;
    }[];
}

export interface ProjectAiMemory {
    id: string;
    text: string;
    /** `auto` comes from consolidating a finished conversation. */
    source: 'ai' | 'user' | 'auto';
    createdAt: string;
    updatedAt?: string;
    lastUsedAt?: string;
    useCount?: number;
}

/** Cold memory: the digest of one finished conversation. */
export interface ProjectAiArchive {
    id: string;
    title: string;
    summary: string;
    decisions: string[];
    tables: string[];
    createdAt: string;
}

/** A complete SKILL.md, including its frontmatter. */
export interface ProjectAiSkill {
    name: string;
    content: string;
}

/** 库表地图里一张表的语义部分；`manual` 的条目不会被自动生成覆盖。 */
export interface ProjectSchemaMapEntry {
    table: string;
    /** 生成或修改时这张表的结构指纹。 */
    fingerprint: string;
    summary: string;
    domain: string;
    terms: string[];
    manual?: boolean;
    updatedAt: string;
}

export interface ProjectSchemaMap {
    entries: ProjectSchemaMapEntry[];
    /** 结构变化后自动调用模型生成，除非为 false。 */
    auto?: boolean;
}

/** Travels with the project; keys and local model ids never do. */
export interface ProjectAiSettings {
    enabled: boolean;
    preferredModel?: { vendor: string; model: string };
    /** Team conventions written by the user, sent to the assistant. */
    rules?: string;
    /** Long-term memory, sent with every new conversation. */
    memories?: ProjectAiMemory[];
    /** Cold memory, searched on demand. */
    archives?: ProjectAiArchive[];
    /** Consolidating finished conversations is on unless this is false. */
    autoMemory?: boolean;
    /** Project skills, embedded so they travel with the file. */
    skills?: ProjectAiSkill[];
    /** Skill names switched off for this project, from any source. */
    disabledSkills?: string[];
    /** Lets the assistant read text files next to the project file. */
    allowProjectFiles?: boolean;
    schemaMap?: ProjectSchemaMap;
}

export const MAX_MAP_ENTRIES = 3000;
export const MAX_MAP_SUMMARY = 200;
export const MAX_MAP_DOMAIN = 20;
export const MAX_MAP_TERMS = 12;
export const MAX_MAP_TERM = 30;

export const MAX_AI_RULES_LENGTH = 20000;
export const MAX_AI_MEMORY_LENGTH = 500;
export const MAX_AI_MEMORIES = 100;
export const MAX_AI_ARCHIVES = 60;
export const MAX_AI_ARCHIVE_SUMMARY = 1500;
export const MAX_AI_ARCHIVE_ITEMS = 12;
export const MAX_PROJECT_SKILLS = 20;
export const MAX_SKILL_CONTENT = 100 * 1024;

const records = (value: unknown, key: string) =>
    Array.isArray(value)
        ? value.filter(
              (m): m is Record<string, unknown> =>
                  !!m &&
                  typeof m === 'object' &&
                  typeof (m as Record<string, unknown>)[key] === 'string'
          )
        : [];

const isoOr = (value: unknown, fallback?: string) =>
    typeof value === 'string' ? value : fallback;

const stringList = (value: unknown, max: number, length: number) =>
    Array.isArray(value)
        ? value
              .filter((s): s is string => typeof s === 'string' && !!s.trim())
              .slice(0, max)
              .map((s) => s.slice(0, length))
        : [];

const parseMemories = (value: unknown): ProjectAiMemory[] =>
    records(value, 'text')
        .slice(0, MAX_AI_MEMORIES)
        .map((m) => ({
            id: typeof m.id === 'string' ? m.id : generateId(),
            text: String(m.text).slice(0, MAX_AI_MEMORY_LENGTH),
            source:
                m.source === 'ai' || m.source === 'auto' ? m.source : 'user',
            createdAt: isoOr(m.createdAt, new Date().toISOString())!,
            ...(isoOr(m.updatedAt) ? { updatedAt: isoOr(m.updatedAt) } : {}),
            ...(isoOr(m.lastUsedAt) ? { lastUsedAt: isoOr(m.lastUsedAt) } : {}),
            ...(typeof m.useCount === 'number' && m.useCount > 0
                ? { useCount: Math.floor(m.useCount) }
                : {}),
        }));

const parseSkills = (value: unknown): ProjectAiSkill[] =>
    records(value, 'content')
        .filter((s) => typeof s.name === 'string' && s.name)
        .slice(0, MAX_PROJECT_SKILLS)
        .map((s) => ({
            name: String(s.name).slice(0, 64),
            content: String(s.content).slice(0, MAX_SKILL_CONTENT),
        }));

const parseArchives = (value: unknown): ProjectAiArchive[] =>
    records(value, 'summary')
        .slice(-MAX_AI_ARCHIVES)
        .map((a) => ({
            id: typeof a.id === 'string' ? a.id : generateId(),
            title: String(a.title ?? '').slice(0, 80) || '对话摘要',
            summary: String(a.summary).slice(0, MAX_AI_ARCHIVE_SUMMARY),
            decisions: stringList(a.decisions, MAX_AI_ARCHIVE_ITEMS, 300),
            tables: stringList(a.tables, 40, 120),
            createdAt: isoOr(a.createdAt, new Date().toISOString())!,
        }));

const parseSchemaMap = (value: unknown): ProjectSchemaMap | undefined => {
    if (!value || typeof value !== 'object') return undefined;
    const v = value as Record<string, unknown>;
    const seen = new Set<string>();
    const entries = records(v.entries, 'table')
        .filter((e) => typeof e.fingerprint === 'string')
        .map((e) => ({
            table: String(e.table).slice(0, 256),
            fingerprint: String(e.fingerprint).slice(0, 64),
            summary: String(e.summary ?? '').slice(0, MAX_MAP_SUMMARY),
            domain: String(e.domain ?? '').slice(0, MAX_MAP_DOMAIN),
            terms: stringList(e.terms, MAX_MAP_TERMS, MAX_MAP_TERM),
            ...(e.manual === true ? { manual: true } : {}),
            updatedAt: isoOr(e.updatedAt, new Date().toISOString())!,
        }))
        .filter((e) => !seen.has(e.table) && !!seen.add(e.table))
        .slice(0, MAX_MAP_ENTRIES)
        .sort((a, b) => a.table.localeCompare(b.table));
    if (!entries.length && v.auto !== false) return undefined;
    return { entries, ...(v.auto === false ? { auto: false } : {}) };
};

export interface ProjectMeta {
    id: string;
    name: string;
    createdAt: string;
    updatedAt: string;
}

export interface ProjectFile extends ProjectMeta {
    format: typeof PROJECT_FORMAT;
    version: number;
    connections: ProjectConnection[];
    ui?: ProjectUiState;
    ai?: ProjectAiSettings;
    diagram: Diagram;
}

export const parseAiSettings = (
    value: unknown
): ProjectAiSettings | undefined => {
    if (!value || typeof value !== 'object') return undefined;
    const v = value as Record<string, unknown>;
    const preferred = v.preferredModel as Record<string, unknown> | undefined;
    const memories = parseMemories(v.memories);
    const archives = parseArchives(v.archives);
    const skills = parseSkills(v.skills);
    const disabledSkills = stringList(v.disabledSkills, 200, 64);
    const schemaMap = parseSchemaMap(v.schemaMap);
    return {
        enabled: v.enabled === true,
        ...(typeof v.rules === 'string' && v.rules.trim()
            ? { rules: v.rules.slice(0, MAX_AI_RULES_LENGTH) }
            : {}),
        ...(memories.length ? { memories } : {}),
        ...(archives.length ? { archives } : {}),
        ...(v.autoMemory === false ? { autoMemory: false } : {}),
        ...(skills.length ? { skills } : {}),
        ...(disabledSkills.length ? { disabledSkills } : {}),
        ...(v.allowProjectFiles === true ? { allowProjectFiles: true } : {}),
        ...(preferred &&
        typeof preferred.vendor === 'string' &&
        typeof preferred.model === 'string'
            ? {
                  preferredModel: {
                      vendor: preferred.vendor,
                      model: preferred.model,
                  },
              }
            : {}),
        ...(schemaMap ? { schemaMap } : {}),
    };
};

/** Keeps only the shareable fields; files before 3.0 get env and read-only. */
export const toProjectConnection = (
    connection: Omit<ProjectConnection, 'env' | 'readOnly'> & {
        env?: unknown;
        readOnly?: unknown;
    }
): ProjectConnection => {
    const { id, name, host, port, user, database, ssl } = connection;
    const env = isConnectionEnv(connection.env)
        ? connection.env
        : guessConnectionEnv(name);
    const readOnly =
        typeof connection.readOnly === 'boolean'
            ? connection.readOnly
            : env === 'prod';
    const ssh = toProjectSsh(connection.ssh);
    return {
        id,
        name,
        host,
        port,
        user,
        database,
        ssl,
        env,
        readOnly,
        ...(ssh ? { ssh } : {}),
    };
};

/** 跳板机设置：不含密码和私钥口令。 */
export const toProjectSsh = (raw: unknown): SshTunnelConfig | undefined => {
    if (!raw || typeof raw !== 'object') return undefined;
    const ssh = raw as Partial<SshTunnelConfig>;
    const host = String(ssh.host ?? '').trim();
    if (!host) return undefined;
    const auth = ssh.auth === 'key' ? 'key' : 'password';
    const keyPath = String(ssh.keyPath ?? '').trim();
    const portText = String(ssh.port ?? '').trim();
    return {
        host,
        ...(portText
            ? { port: /^\d+$/.test(portText) ? Number(portText) : portText }
            : {}),
        user: String(ssh.user ?? '').trim(),
        auth,
        ...(auth === 'key' && keyPath ? { keyPath } : {}),
    };
};

export const createProjectFile = ({
    name,
    databaseType,
    ai,
}: {
    name: string;
    databaseType: DatabaseType;
    ai?: ProjectAiSettings;
}): ProjectFile => {
    const now = new Date();
    return {
        format: PROJECT_FORMAT,
        version: PROJECT_VERSION,
        id: generateId(),
        name,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
        connections: [],
        ...(ai ? { ai: parseAiSettings(ai) } : {}),
        diagram: {
            id: generateDiagramId(),
            name,
            databaseType,
            createdAt: now,
            updatedAt: now,
            tables: [],
            relationships: [],
            dependencies: [],
            areas: [],
            customTypes: [],
            notes: [],
        },
    };
};

export const serializeProject = (project: ProjectFile): string =>
    JSON.stringify(
        {
            format: PROJECT_FORMAT,
            version: PROJECT_VERSION,
            id: project.id,
            name: project.name,
            createdAt: project.createdAt,
            updatedAt: project.updatedAt,
            connections: project.connections.map(toProjectConnection),
            ui: project.ui,
            ai: parseAiSettings(project.ai),
            diagram: project.diagram,
        },
        null,
        2
    );

export class ProjectFileError extends Error {}

/** Older ClickHouse imports saved skip indexes with `type: ''`. */
const dropUnknownIndexTypes = (tables: unknown) =>
    Array.isArray(tables)
        ? tables.map((table) =>
              table && Array.isArray(table.indexes)
                  ? {
                        ...table,
                        indexes: table.indexes.map(
                            (index: Record<string, unknown>) =>
                                index &&
                                'type' in index &&
                                !INDEX_TYPES.some((t) => t === index.type)
                                    ? { ...index, type: undefined }
                                    : index
                        ),
                    }
                  : table
          )
        : tables;

export const parseProject = (content: string): ProjectFile => {
    let data: Record<string, unknown>;
    try {
        data = JSON.parse(content);
    } catch {
        throw new ProjectFileError('文件不是有效的 JSON');
    }
    if (
        !data ||
        (data.format !== PROJECT_FORMAT &&
            !LEGACY_PROJECT_FORMATS.includes(String(data.format)))
    ) {
        throw new ProjectFileError(
            `不是 ${APP_NAME} 项目文件（.${PROJECT_EXT}）`
        );
    }
    if (typeof data.version !== 'number' || data.version > PROJECT_VERSION) {
        throw new ProjectFileError(
            `项目文件由更新版本的 ${APP_NAME} 创建，请先升级程序`
        );
    }
    const raw = (data.diagram ?? {}) as Record<string, unknown>;
    const parsed = diagramSchema.safeParse({
        ...raw,
        tables: dropUnknownIndexTypes(raw.tables),
        createdAt: new Date(String(raw.createdAt ?? Date.now())),
        updatedAt: new Date(String(raw.updatedAt ?? Date.now())),
    });
    if (!parsed.success) {
        throw new ProjectFileError('项目中的表结构数据已损坏，无法打开');
    }
    const connections = Array.isArray(data.connections)
        ? (data.connections as ProjectConnection[])
              .filter((c) => c && typeof c.id === 'string' && c.host)
              .map(toProjectConnection)
        : [];
    const now = new Date().toISOString();
    return {
        format: PROJECT_FORMAT,
        version: PROJECT_VERSION,
        id: typeof data.id === 'string' ? data.id : generateId(),
        name:
            typeof data.name === 'string' && data.name.trim()
                ? data.name
                : parsed.data.name,
        createdAt: typeof data.createdAt === 'string' ? data.createdAt : now,
        updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : now,
        connections,
        ui: (data.ui as ProjectUiState | undefined) ?? undefined,
        ai: parseAiSettings(data.ai),
        diagram: parsed.data,
    };
};

export const projectNameFromPath = (path: string) =>
    path
        .split(/[\\/]/)
        .pop()
        ?.replace(/\.(dbm|biaomo|chartdb)$/i, '') ?? path;
