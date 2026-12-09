import { describe, expect, it } from 'vitest';
import { DatabaseType } from '@/lib/domain/database-type';
import {
    createProjectFile,
    parseProject,
    ProjectFileError,
    projectNameFromPath,
    serializeProject,
} from '../project-file';

describe('project file', () => {
    it('round-trips the diagram and keeps ids stable', () => {
        const project = createProjectFile({
            name: '订单中心',
            databaseType: DatabaseType.POSTGRESQL,
        });
        project.diagram.tables = [
            {
                id: 't1',
                name: 'ord_order',
                schema: 'public',
                x: 0,
                y: 0,
                fields: [],
                indexes: [],
                color: '#fff',
                isView: false,
                createdAt: 1,
                group: 'ord',
            },
        ];
        const parsed = parseProject(serializeProject(project));
        expect(parsed.id).toBe(project.id);
        expect(parsed.name).toBe('订单中心');
        expect(parsed.diagram.id).toBe(project.diagram.id);
        expect(parsed.diagram.databaseType).toBe(DatabaseType.POSTGRESQL);
        expect(parsed.diagram.createdAt).toBeInstanceOf(Date);
        expect(parsed.diagram.tables?.[0]).toMatchObject({
            id: 't1',
            group: 'ord',
        });
    });

    it('keeps AI settings but drops anything beyond vendor and model', () => {
        const project = createProjectFile({
            name: 'p',
            databaseType: DatabaseType.CLICKHOUSE,
            ai: {
                enabled: true,
                preferredModel: {
                    vendor: 'deepseek',
                    model: 'deepseek-chat',
                    apiKey: 'sk-should-not-leak',
                } as never,
            },
        });
        const content = serializeProject(project);
        expect(content).not.toContain('sk-should-not-leak');
        expect(parseProject(content).ai).toEqual({
            enabled: true,
            preferredModel: { vendor: 'deepseek', model: 'deepseek-chat' },
        });
        const legacy = JSON.parse(content);
        delete legacy.ai;
        expect(parseProject(JSON.stringify(legacy)).ai).toBeUndefined();
    });

    it('keeps project rules and memories', () => {
        const project = createProjectFile({
            name: 'p',
            databaseType: DatabaseType.MYSQL,
            ai: {
                enabled: true,
                rules: '表名小写',
                memories: [
                    {
                        id: 'm1',
                        text: '金额用 decimal(18,2)',
                        source: 'ai',
                        createdAt: '2026-01-01T00:00:00.000Z',
                    },
                ],
            },
        });
        const parsed = parseProject(serializeProject(project)).ai;
        expect(parsed?.rules).toBe('表名小写');
        expect(parsed?.memories).toEqual(project.ai?.memories);
        const broken = JSON.parse(serializeProject(project));
        broken.ai.memories = [{ nope: 1 }, { text: 'x', source: 'evil' }];
        expect(parseProject(JSON.stringify(broken)).ai?.memories).toEqual([
            expect.objectContaining({ text: 'x', source: 'user' }),
        ]);
    });

    it('never writes passwords into the file', () => {
        const project = createProjectFile({
            name: 'p',
            databaseType: DatabaseType.MYSQL,
        });
        project.connections = [
            {
                id: 'c1',
                name: 'dev',
                host: '10.0.0.1',
                port: 3306,
                user: 'root',
                database: 'app',
                password: 'secret',
                encryptedPassword: 'cipher',
            } as never,
        ];
        const content = serializeProject(project);
        expect(content).not.toContain('secret');
        expect(content).not.toContain('cipher');
        expect(parseProject(content).connections).toEqual([
            {
                id: 'c1',
                name: 'dev',
                host: '10.0.0.1',
                port: 3306,
                user: 'root',
                database: 'app',
                ssl: undefined,
                env: 'dev',
                readOnly: false,
            },
        ]);
    });

    it('fills in environment and read-only for connections saved before 3.0', () => {
        const file = JSON.parse(
            serializeProject(
                createProjectFile({
                    name: 'p',
                    databaseType: DatabaseType.POSTGRESQL,
                })
            )
        );
        file.connections = [
            { id: 'a', name: '生产', host: 'h' },
            { id: 'b', name: 'uat', host: 'h' },
            { id: 'c', name: 'test-01', host: 'h' },
            { id: 'd', name: '本地', host: 'h' },
            { id: 'e', name: 'prod', host: 'h', env: 'dev', readOnly: false },
            { id: 'f', name: 'x', host: 'h', env: 'evil', readOnly: 'yes' },
        ];
        const connections = parseProject(JSON.stringify(file)).connections;
        expect(connections.map((c) => [c.env, c.readOnly])).toEqual([
            ['prod', true],
            ['staging', false],
            ['test', false],
            ['dev', false],
            ['dev', false],
            ['dev', false],
        ]);
    });

    it('rejects files that are not projects', () => {
        expect(() => parseProject('not json')).toThrow(ProjectFileError);
        expect(() => parseProject('{"tables": []}')).toThrow(ProjectFileError);
        expect(() =>
            parseProject(
                JSON.stringify({
                    format: 'dbdraft-project',
                    version: 99,
                    diagram: {},
                })
            )
        ).toThrow(/更新版本/);
    });

    it('opens project files saved before the rename', () => {
        const legacy = JSON.parse(
            serializeProject(
                createProjectFile({
                    name: '旧项目',
                    databaseType: DatabaseType.MYSQL,
                })
            )
        );
        for (const format of ['chartdb-project', 'biaomo-project']) {
            legacy.format = format;
            const parsed = parseProject(JSON.stringify(legacy));
            expect(parsed.name).toBe('旧项目');
            expect(JSON.parse(serializeProject(parsed)).format).toBe(
                'dbdraft-project'
            );
        }
    });

    it('opens ClickHouse projects whose skip indexes were saved with an empty type', () => {
        const file = JSON.parse(
            serializeProject(
                createProjectFile({
                    name: 'ck',
                    databaseType: DatabaseType.CLICKHOUSE,
                })
            )
        );
        file.diagram.tables = [
            {
                id: 't1',
                name: 'logs',
                schema: 'default',
                x: 0,
                y: 0,
                fields: [],
                indexes: [
                    {
                        id: 'i1',
                        name: 'idx_trace',
                        unique: false,
                        fieldIds: [],
                        createdAt: 1,
                        type: '',
                    },
                    {
                        id: 'i2',
                        name: 'idx_btree',
                        unique: false,
                        fieldIds: [],
                        createdAt: 1,
                        type: 'btree',
                    },
                ],
                color: '#fff',
                isView: false,
                createdAt: 1,
            },
        ];
        const indexes = parseProject(JSON.stringify(file)).diagram.tables?.[0]
            .indexes;
        expect(indexes?.map((i) => i.type)).toEqual([undefined, 'btree']);
    });

    it('derives a name from the path', () => {
        expect(projectNameFromPath('D:\\work\\订单中心.dbm')).toBe('订单中心');
        expect(projectNameFromPath('D:\\work\\旧项目.chartdb')).toBe('旧项目');
        expect(projectNameFromPath('D:\\work\\测试.biaomo')).toBe('测试');
    });
});
