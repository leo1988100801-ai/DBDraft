import { diagramSchema, type Diagram } from '@/lib/domain/diagram';
import type { DatabaseType } from '@/lib/domain/database-type';
import { generateDiagramId, generateId } from '@/lib/utils';
import type { ConnectionProfile } from '../connection-profiles';
import { APP_NAME, PROJECT_EXT } from '@/lib/brand';

export const PROJECT_FORMAT = 'dbdraft-project';
const LEGACY_PROJECT_FORMATS = ['biaomo-project', 'chartdb-project'];
export const PROJECT_VERSION = 1;

/** A connection as stored in the project file: never contains a password. */
export type ProjectConnection = Omit<ConnectionProfile, 'encryptedPassword'>;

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
    diagram: Diagram;
}

const stripPassword = (connection: ProjectConnection): ProjectConnection => {
    const {
        id,
        name,
        host,
        port,
        user,
        database,
        ssl,
    }: ProjectConnection & { password?: string; encryptedPassword?: string } =
        connection;
    return { id, name, host, port, user, database, ssl };
};

export const createProjectFile = ({
    name,
    databaseType,
}: {
    name: string;
    databaseType: DatabaseType;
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
            connections: project.connections.map(stripPassword),
            ui: project.ui,
            diagram: project.diagram,
        },
        null,
        2
    );

export class ProjectFileError extends Error {}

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
        createdAt: new Date(String(raw.createdAt ?? Date.now())),
        updatedAt: new Date(String(raw.updatedAt ?? Date.now())),
    });
    if (!parsed.success) {
        throw new ProjectFileError('项目中的表结构数据已损坏，无法打开');
    }
    const connections = Array.isArray(data.connections)
        ? (data.connections as ProjectConnection[])
              .filter((c) => c && typeof c.id === 'string' && c.host)
              .map(stripPassword)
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
        diagram: parsed.data,
    };
};

export const projectNameFromPath = (path: string) =>
    path
        .split(/[\\/]/)
        .pop()
        ?.replace(/\.(dbm|biaomo|chartdb)$/i, '') ?? path;
