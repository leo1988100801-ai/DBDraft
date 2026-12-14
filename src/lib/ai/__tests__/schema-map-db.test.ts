import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseType } from '@/lib/domain/database-type';
import type { Diagram } from '@/lib/domain/diagram';
import type { DBField } from '@/lib/domain/db-field';
import type { DBTable } from '@/lib/domain/db-table';

const env = vi.hoisted(() => ({
    projectId: 'p1',
    aiEnabled: true,
    dbDiagram: undefined as unknown as Diagram,
    allowed: [] as { profile: { id: string; name: string } }[],
    failFor: '' as string,
}));
const schema = vi.hoisted(() => vi.fn());
const fetchMetadata = vi.hoisted(() => vi.fn());

vi.mock('@/lib/desktop/desktop-bridge', () => ({
    desktopBridge: { fetchMetadata, aiQuery: { schema } },
}));
vi.mock('@/lib/desktop/project/project-store', () => ({
    getProjectAi: () => ({ enabled: env.aiEnabled }),
    getProjectState: () => ({ project: { id: env.projectId } }),
}));
vi.mock('@/lib/desktop/connection-profiles', () => ({
    cleanIpcError: (e: unknown) => (e as Error).message,
}));
vi.mock('@/lib/desktop/project/project-file', () => ({
    toProjectConnection: (p: { name: string }) => ({
        name: p.name,
        env: 'test',
    }),
}));
vi.mock('../db-tools', () => ({
    aiConnections: async () => ({ allowed: env.allowed, blocked: 0 }),
    aiQueryTarget: (_t: unknown, profile: { id: string }) => ({
        connection: { id: profile.id },
    }),
}));
vi.mock('@/lib/data/import-metadata/scripts/scripts', () => ({
    importMetadataScripts: { postgresql: () => 'select 1' },
}));
vi.mock('@/lib/data/import-metadata/metadata-types/database-metadata', () => ({
    loadDatabaseMetadata: () => ({ database_name: 'flopotech' }),
}));
vi.mock('@/lib/data/import-metadata/import', () => ({
    loadFromDatabaseMetadata: async () => env.dbDiagram,
}));

const {
    checkDatabases,
    dbCheckDue,
    getCheckHours,
    loadDbState,
    matchCatalog,
    rowMagnitude,
    setCheckHours,
    summarizeDiff,
} = await import('../schema-map-db');

let seq = 0;
const field = (
    name: string,
    type = 'bigint',
    extra: Partial<DBField> = {}
): DBField => ({
    id: `f${++seq}`,
    name,
    type: { id: type, name: type },
    primaryKey: false,
    unique: false,
    nullable: true,
    createdAt: 0,
    ...extra,
});

const table = (
    name: string,
    fields: DBField[],
    schemaName = 'public'
): DBTable => ({
    id: `t_${name}_${++seq}`,
    name,
    schema: schemaName,
    x: 0,
    y: 0,
    fields,
    indexes: [],
    color: '',
    isView: false,
    createdAt: 0,
});

const diagram = (tables: DBTable[]): Diagram => ({
    id: 'd',
    name: '测试',
    databaseType: DatabaseType.POSTGRESQL,
    tables,
    relationships: [],
    createdAt: new Date(0),
    updatedAt: new Date(0),
});

const design = () =>
    diagram([
        table('users', [field('id'), field('name', 'varchar'), field('age')]),
        table('orders', [field('id'), field('amount', 'numeric')]),
        table('draft_only', [field('id')]),
    ]);
const db = () =>
    diagram([
        table('users', [
            field('id'),
            field('name', 'text'),
            field('mobile', 'varchar'),
        ]),
        table('orders', [field('id'), field('amount', 'numeric')]),
        table('db_only', [field('id')]),
        table('other_schema_table', [field('id')], 'audit'),
    ]);

beforeEach(() => {
    localStorage.clear();
    env.projectId = 'p1';
    env.aiEnabled = true;
    env.allowed = [];
    env.failFor = '';
    schema.mockReset();
    fetchMetadata.mockReset();
});

describe('库表地图的真实库检查', () => {
    it('行数换成量级', () => {
        expect(rowMagnitude(undefined)).toBeUndefined();
        expect(rowMagnitude(12)).toBe('千行以下');
        expect(rowMagnitude(5_000)).toBe('千级');
        expect(rowMagnitude(3_500_000)).toBe('百万级');
        expect(rowMagnitude(2e9)).toBe('亿级以上');
    });

    it('差异只列缺表、缺字段和类型不同，其他模式的库表不算', () => {
        const diff = summarizeDiff(design(), db());
        expect(diff.designOnlyTables).toEqual(['public.draft_only']);
        expect(diff.dbOnlyTables).toEqual(['public.db_only']);
        expect(diff.tables).toEqual([
            {
                table: 'public.users',
                designOnly: ['age'],
                dbOnly: ['mobile'],
                changed: ['name：设计 varchar，库里 text'],
            },
        ]);
        expect(diff.truncated).toBeUndefined();
    });

    it('目录里的行数和 ClickHouse 引擎、键对到关系图的表', () => {
        const pg = matchCatalog(design().tables!, DatabaseType.POSTGRESQL, [
            {
                schema: 'public',
                items: [
                    { kind: 'table', name: 'USERS', rows: 120_000 },
                    { kind: 'view', name: 'orders', rows: 1 },
                ],
            },
        ]);
        expect(pg).toEqual({ 'public.users': { rows: '十万级' } });
        const ch = matchCatalog(
            [table('events', [field('id')], 'risk')],
            DatabaseType.CLICKHOUSE,
            [
                {
                    database: 'risk',
                    items: [
                        {
                            kind: 'table',
                            name: 'events',
                            rows: 50_000_000,
                            detail: 'MergeTree',
                            sortingKey: 'event_time, id',
                            partitionKey: 'toYYYYMM(event_time)',
                        },
                    ],
                },
            ]
        );
        expect(ch).toEqual({
            'risk.events': {
                rows: '千万级',
                engine: 'MergeTree',
                sortingKey: 'event_time, id',
                partitionKey: 'toYYYYMM(event_time)',
            },
        });
    });

    it('检查间隔可以设置和关闭，刚检查过不重复', () => {
        expect(getCheckHours()).toBe(24);
        setCheckHours(1000);
        expect(getCheckHours()).toBe(168);
        expect(dbCheckDue('p1')).toBe(true);
        localStorage.setItem(
            'dbdraft-schema-map-db:p1',
            JSON.stringify({ checkedAt: new Date().toISOString(), checks: [] })
        );
        expect(dbCheckDue('p1')).toBe(false);
        expect(dbCheckDue('p1', Date.now() + 11 * 60 * 1000)).toBe(true);
        setCheckHours(0);
        expect(dbCheckDue('p2')).toBe(false);
    });

    it('逐个检查允许 AI 的连接，结果只存本机，单个连接失败不影响其他', async () => {
        env.dbDiagram = db();
        env.allowed = [
            { profile: { id: 'c1', name: '测试库' } },
            { profile: { id: 'c2', name: '坏连接' } },
        ];
        fetchMetadata.mockImplementation(
            async ({ connection }: { connection: { id: string } }) => {
                if (connection.id === 'c2') throw new Error('连接超时');
                return '{}';
            }
        );
        schema.mockResolvedValue([{ kind: 'table', name: 'users', rows: 42 }]);
        await checkDatabases({ projectId: 'p1', diagram: design() });
        expect(schema).toHaveBeenCalledWith(
            expect.objectContaining({
                node: {
                    kind: 'schema',
                    database: 'flopotech',
                    schema: 'public',
                },
            })
        );
        const state = loadDbState('p1');
        expect(state.checkedAt).toBeTruthy();
        expect(state.checks.map((c) => [c.connection, c.error])).toEqual([
            ['测试库', undefined],
            ['坏连接', '连接超时'],
        ]);
        expect(state.checks[0].tables).toEqual({
            'public.users': { rows: '千行以下' },
        });
        expect(state.checks[0].diff?.dbOnlyTables).toEqual(['public.db_only']);
    });

    it('本机最多保留 20 个项目的检查结果，删掉最久没检查的', async () => {
        for (let i = 0; i < 25; i++) {
            localStorage.setItem(
                `dbdraft-schema-map-db:old${i}`,
                JSON.stringify({
                    checkedAt: new Date(2026, 0, i + 1).toISOString(),
                    checks: [],
                })
            );
        }
        localStorage.setItem('other-key', '1');
        env.dbDiagram = db();
        await checkDatabases({ projectId: 'p1', diagram: design() });
        const kept = Object.keys(localStorage).filter((k) =>
            k.startsWith('dbdraft-schema-map-db:')
        );
        expect(kept).toHaveLength(20);
        expect(kept).toContain('dbdraft-schema-map-db:p1');
        expect(kept).not.toContain('dbdraft-schema-map-db:old5');
        expect(kept).toContain('dbdraft-schema-map-db:old24');
        expect(localStorage.getItem('other-key')).toBe('1');
    });

    it('项目没开 AI 或中途换了项目时不保存', async () => {
        env.aiEnabled = false;
        await checkDatabases({ projectId: 'p1', diagram: design() });
        expect(fetchMetadata).not.toHaveBeenCalled();
        env.aiEnabled = true;
        env.dbDiagram = db();
        env.allowed = [{ profile: { id: 'c1', name: '测试库' } }];
        fetchMetadata.mockImplementation(async () => {
            env.projectId = 'p9';
            return '{}';
        });
        schema.mockResolvedValue([]);
        await checkDatabases({ projectId: 'p1', diagram: design() });
        expect(loadDbState('p1').checks).toEqual([]);
    });
});
