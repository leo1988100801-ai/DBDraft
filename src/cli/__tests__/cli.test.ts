import { describe, expect, it } from 'vitest';
import { DatabaseType } from '@/lib/domain/database-type';
import type { DBField } from '@/lib/domain/db-field';
import type { DBTable } from '@/lib/domain/db-table';
import {
    createProjectFile,
    serializeProject,
    type ProjectFile,
} from '@/lib/desktop/project/project-file';
import { parseArgs, CliError } from '../args';
import { runCli, type CliHost } from '../index';

let seq = 0;
const field = (name: string, extra: Partial<DBField> = {}): DBField => ({
    id: `f${++seq}`,
    name,
    type: { id: 'bigint', name: 'bigint' },
    primaryKey: false,
    unique: false,
    nullable: true,
    createdAt: 0,
    ...extra,
});
const table = (
    name: string,
    fields: DBField[],
    extra: Partial<DBTable> = {}
): DBTable => ({
    id: `t_${name}`,
    name,
    schema: 'public',
    x: 0,
    y: 0,
    fields,
    indexes: [],
    color: '',
    isView: false,
    createdAt: 0,
    ...extra,
});

const makeProject = (): ProjectFile => {
    const p = createProjectFile({
        name: '权限',
        databaseType: DatabaseType.POSTGRESQL,
        ai: {
            enabled: true,
            rules: '表名用小写加下划线',
            memories: [
                {
                    id: 'm1',
                    text: '金额用 numeric(18,2)',
                    source: 'user',
                    createdAt: '2026-01-01',
                },
            ],
        },
    });
    p.id = 'proj1';
    p.diagram.tables = [
        table(
            'auth_role',
            [
                field('role_id', { primaryKey: true, nullable: false }),
                field('role_name', {
                    type: { id: 'varchar', name: 'varchar' },
                    characterMaximumLength: '64',
                    comments: '角色名',
                }),
            ],
            { comments: '角色' }
        ),
        table('act_info', [field('id', { primaryKey: true })], {
            comments: '账户信息',
            group: '账户',
        }),
    ];
    p.ai!.schemaMap = {
        entries: [
            {
                table: 'public.auth_role',
                fingerprint: 'x',
                summary: '系统角色定义，一行一个角色',
                domain: '权限',
                terms: ['角色', '岗位'],
                updatedAt: '2026-01-01',
            },
        ],
    };
    p.connections = [
        {
            id: 'c1',
            name: '测试库',
            host: '10.0.0.1',
            port: '5432',
            user: 'reader',
            database: 'risk',
            ssl: false,
            env: 'test',
            readOnly: false,
        },
        {
            id: 'c2',
            name: '生产库',
            host: '10.0.0.2',
            port: '5432',
            user: 'reader',
            database: 'risk',
            ssl: false,
            env: 'prod',
            readOnly: true,
        },
    ];
    return p;
};

const column = (
    table: string,
    name: string,
    position: number,
    type: string,
    extra: Record<string, unknown> = {}
) => ({
    schema: 'public',
    table,
    name,
    ordinal_position: position,
    type,
    character_maximum_length: null,
    precision: null,
    nullable: true,
    default: '',
    collation: '',
    comment: '',
    ...extra,
});

/** 真实库：auth_role 的 role_name 长度不同、多一个字段；没有 act_info；多一张 audit_log。 */
const dbMetadata = {
    database_name: 'risk',
    version: '16',
    fk_info: [],
    pk_info: [
        {
            schema: 'public',
            table: 'auth_role',
            column: 'role_id',
            pk_def: 'PRIMARY KEY (role_id)',
        },
    ],
    columns: [
        column('auth_role', 'role_id', 1, 'bigint', { nullable: false }),
        column('auth_role', 'role_name', 2, 'character varying', {
            character_maximum_length: '32',
            comment: '角色名',
        }),
        column('auth_role', 'created_at', 3, 'timestamp'),
        column('audit_log', 'id', 1, 'bigint'),
    ],
    indexes: [],
    tables: [
        { schema: 'public', table: 'auth_role', comment: '角色' },
        { schema: 'public', table: 'audit_log' },
    ],
    views: [],
};

const written: Record<string, string | Uint8Array> = {};
const metadataRequests: { scope: string; connection: string }[] = [];
const queryRequests: Record<string, unknown>[] = [];
const sampleRows = Array.from({ length: 5 }, (_, i) => [i + 1, `角色${i + 1}`]);
const fakeReadOnly = (sql: string) => {
    if (/^\s*(delete|update|insert|drop)/i.test(sql)) {
        throw Object.assign(new Error('命令行只能执行只读查询'), {
            exitCode: 3,
        });
    }
};

const host = (files: Record<string, string>, cwd = 'd:/work'): CliHost => ({
    version: '3.0.0-test',
    cwd,
    writeFile: (file, data) => {
        written[file] = data;
    },
    fetchMetadata: async ({ scope, connection, query }) => {
        expect(query).not.toBe('');
        metadataRequests.push({ scope, connection: connection.name });
        return JSON.stringify(dbMetadata);
    },
    query: async ({ connection, ...request }) => {
        fakeReadOnly(request.sql);
        queryRequests.push({ ...request, connection: connection.name });
        return {
            columns: [
                { name: 'role_id', kind: 'number' },
                { name: 'role_name', kind: 'text' },
            ],
            rows: sampleRows.slice(0, request.limit),
            more: request.limit < sampleRows.length,
            ms: 12,
        };
    },
    exportQuery: async ({ connection, ...request }) => {
        fakeReadOnly(request.sql);
        queryRequests.push({ ...request, connection: connection.name });
        return { rows: sampleRows.length, bytes: 99, ms: 30 };
    },
    resolvePath: (base, target) =>
        /^[a-z]:\//i.test(target) ? target : `${base}/${target}`,
    readText: (file) => {
        if (!(file in files)) throw new Error('ENOENT');
        return files[file];
    },
    exists: (file) => file in files,
    listDir: (dir) =>
        Object.keys(files)
            .filter((f) => f.startsWith(`${dir}/`))
            .map((f) => f.slice(dir.length + 1)),
    connectionStatus: (scope, connections) => {
        expect(scope).toBe('project-proj1');
        return Object.fromEntries(
            connections.map((c) => [
                c.id,
                c.id === 'c1'
                    ? { hasPassword: true, cli: true, stale: false }
                    : { hasPassword: false, cli: false, stale: false },
            ])
        );
    },
});

const files = () => ({ 'd:/work/权限.dbm': serializeProject(makeProject()) });
const run = (argv: string[], f: Record<string, string> = files()) =>
    runCli(argv, host(f));
const json = async (argv: string[]) => {
    const r = await run(argv);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    return JSON.parse(r.stdout);
};

describe('命令行', () => {
    it('解析参数：取值、开关、选项校验', () => {
        const defs = [
            { name: 'project', value: '<文件>', description: '' },
            { name: 'help', description: '' },
            {
                name: 'format',
                value: '<格式>',
                description: '',
                choices: ['json', 'table'],
            },
        ];
        expect(
            parseArgs(['a', '--project', 'x.dbm', '--help', 'b'], defs)
        ).toEqual({
            positionals: ['a', 'b'],
            options: { project: 'x.dbm', help: true },
        });
        expect(parseArgs(['--format=table'], defs).options.format).toBe(
            'table'
        );
        expect(() => parseArgs(['--nope'], defs)).toThrow(CliError);
        expect(() => parseArgs(['--project'], defs)).toThrow('需要取值');
        expect(() => parseArgs(['--format', 'xml'], defs)).toThrow('只能是');
    });

    it('帮助列出全部命令，未知命令返回 2', async () => {
        const r = await run(['--help']);
        expect(r.code).toBe(0);
        for (const name of [
            'info',
            'tables',
            'table',
            'search',
            'rules',
            'capabilities',
            'guide',
        ]) {
            expect(r.stdout).toContain(`  ${name}`);
        }
        const bad = await run(['nope']);
        expect(bad.code).toBe(2);
        expect(bad.stderr).toContain('没有这条命令：nope');
        const tableHelp = await run(['table', '--help']);
        expect(tableHelp.stdout).toContain('dbdraft table <表名...>');
        expect((await run(['--version'])).stdout).toBe('3.0.0-test\n');
    });

    it('info：项目概况和连接授权，不输出账号和密码', async () => {
        const data = await json(['info']);
        expect(data).toMatchObject({
            project: '权限',
            databaseType: 'postgresql',
            tableCount: 2,
            groups: ['账户'],
            ai: {
                enabled: true,
                hasRules: true,
                memoryCount: 1,
                domains: ['权限'],
            },
        });
        expect(data.connections).toEqual([
            expect.objectContaining({
                name: '测试库',
                env: 'test',
                allowCli: true,
                passwordSaved: true,
                usable: true,
            }),
            expect.objectContaining({
                name: '生产库',
                env: 'prod',
                readOnly: true,
                usable: false,
            }),
        ]);
        expect(JSON.stringify(data)).not.toContain('reader');
    });

    it('没写 --project 时只有一个 .dbm 才自动使用', async () => {
        const two = { ...files(), 'd:/work/另一个.dbm': '{}' };
        const r = await run(['info'], two);
        expect(r.code).toBe(2);
        expect(r.stderr).toContain('当前目录有多个项目文件');
        const ok = await run(['info', '--project', 'd:/work/权限.dbm'], two);
        expect(ok.code).toBe(0);
        const none = await run(['info'], {});
        expect(none.stderr).toContain('请用 --project 指定项目文件');
        const broken = await run(
            ['info', '--project', 'd:/work/另一个.dbm'],
            two
        );
        expect(broken.code).toBe(1);
        expect(broken.stderr).toContain('读取项目文件失败');
    });

    it('tables、table、search、rules', async () => {
        const list = await json(['tables', '--domain', '权限']);
        expect(list.tables).toEqual([
            expect.objectContaining({
                name: 'public.auth_role',
                comment: '角色',
                domain: '权限',
                summary: '系统角色定义，一行一个角色',
            }),
        ]);
        const detail = await json(['table', 'auth_role']);
        expect(detail.tables[0].fields[1]).toMatchObject({
            name: 'role_name',
            type: 'varchar(64)',
            comment: '角色名',
        });
        const missing = await run(['table', 'nope']);
        expect(missing.code).toBe(1);
        expect(missing.stderr).toContain('找不到表：nope');
        const found = await json(['search', '角色有多少个']);
        expect(found.results[0].table).toBe('public.auth_role');
        expect(found.notes).toContain('需要完整字段时用 dbdraft table <表名>');
        expect((await run(['search'])).code).toBe(2);
        expect(await json(['rules'])).toEqual({
            rules: '表名用小写加下划线',
            memories: ['金额用 numeric(18,2)'],
        });
    });

    it('--format table 输出给人看的文字', async () => {
        const r = await run(['info', '--format', 'table']);
        expect(r.stdout).toContain('项目：权限（postgresql）');
        expect(r.stdout).toContain(
            '测试库（测试）10.0.0.1:5432/risk  命令行可用'
        );
        expect(r.stdout).toContain('没有在 DBDraft 里勾选“允许命令行使用”');
    });

    it('capabilities 和 guide 从同一份命令定义生成', async () => {
        const caps = await json(['capabilities']);
        expect(caps.version).toBe('3.0.0-test');
        const names = caps.commands.map((c: { name: string }) => c.name);
        expect(names).toEqual(
            expect.arrayContaining(['info', 'table', 'search', 'guide'])
        );
        expect(
            caps.commands.find((c: { name: string }) => c.name === 'table')
                .usage
        ).toBe('dbdraft table <表名...> [--project <项目.dbm>]');
        expect(caps.project.connections).toHaveLength(2);
        expect(caps.exitCodes['3']).toContain('被拒绝');
        const guide = (await run(['guide'])).stdout;
        for (const name of names) expect(guide).toContain(`### ${name}`);
        expect(guide).toContain('## 典型流程');
        const noProject = await runCli(['capabilities'], host({}));
        expect(JSON.parse(noProject.stdout).project).toBeUndefined();
    });

    it('ddl：与界面导出一致，可只导出部分表、换方言、写文件', async () => {
        const all = await json(['ddl']);
        expect(all).toMatchObject({
            databaseType: 'postgresql',
            dialect: 'postgresql',
            tableCount: 2,
        });
        expect(all.sql).toContain('CREATE TABLE "public"."auth_role"');
        expect(all.sql).toContain('"public"."act_info"');
        const one = await json(['ddl', 'auth_role', '--dialect', 'mysql']);
        expect(one.tableCount).toBe(1);
        expect(one.sql).not.toContain('act_info');
        const text = await run(['ddl', 'auth_role', '--format', 'table']);
        expect(text.stdout.startsWith('CREATE SCHEMA')).toBe(true);
        const bad = await run(['ddl', '--dialect', 'oracle']);
        expect(bad.code).toBe(2);
        expect(bad.stderr).toContain('可选：');
        const out = await json(['ddl', '--out', '建表.sql']);
        expect(out.file).toBe('d:/work/建表.sql');
        expect(written['d:/work/建表.sql']).toBe(all.sql);
        const exists = await run(['ddl', '--out', '权限.dbm']);
        expect(exists.code).toBe(2);
        expect(exists.stderr).toContain('要覆盖请加 --force');
    });

    it('dict：生成 Word 数据字典，必须指定 --out', async () => {
        expect((await run(['dict'])).code).toBe(2);
        expect((await run(['dict', '--out', 'a.txt'])).stderr).toContain(
            '.docx'
        );
        const data = await json(['dict', '--out', '字典.docx']);
        expect(data).toMatchObject({
            file: 'd:/work/字典.docx',
            title: '权限 数据字典',
            tableCount: 2,
            groups: ['账户', '未分组'],
        });
        const bytes = written['d:/work/字典.docx'] as Uint8Array;
        expect(bytes.length).toBe(data.bytes);
        expect(String.fromCharCode(bytes[0], bytes[1])).toBe('PK');
        const group = await json([
            'dict',
            '--group',
            '账户',
            '--out',
            '账户.docx',
        ]);
        expect(group.tableCount).toBe(1);
        expect(
            (await run(['dict', '--group', '无', '--out', 'b.docx'])).code
        ).toBe(1);
    });

    it('schema、diff：只用允许命令行使用的连接，diff 只输出不执行', async () => {
        metadataRequests.length = 0;
        const denied = await run(['schema', '--conn', '生产库']);
        expect(denied.code).toBe(3);
        expect(denied.stderr).toContain('允许命令行使用');
        expect((await run(['schema'])).code).toBe(2);
        expect((await run(['schema', '--conn', '没有'])).code).toBe(2);
        expect(metadataRequests).toEqual([]);

        const list = await json(['schema', '--conn', '测试库']);
        expect(list).toMatchObject({
            connection: '测试库',
            database: 'risk',
            tableCount: 2,
        });
        const detail = await json(['schema', 'auth_role', '--conn', '测试库']);
        expect(
            detail.tables[0].fields.map((f: { name: string }) => f.name)
        ).toEqual(['role_id', 'role_name', 'created_at']);
        expect(metadataRequests[0]).toEqual({
            scope: 'project-proj1',
            connection: '测试库',
        });

        const result = await json(['diff', '--conn', '测试库']);
        expect(result.summary).toMatchObject({
            designOnlyTables: 1,
            dbOnlyTables: 1,
            dbOnlyFields: 1,
            changedFields: 1,
        });
        expect(result.tables).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    table: 'public.auth_role',
                    status: 'changed',
                    dbOnlyFields: ['created_at'],
                    changedFields: [
                        expect.objectContaining({
                            name: 'role_name',
                            changes: ['类型'],
                        }),
                    ],
                }),
                expect.objectContaining({
                    table: 'public.act_info',
                    status: 'designOnly',
                }),
                expect.objectContaining({
                    table: 'public.audit_log',
                    status: 'dbOnly',
                }),
            ])
        );
        expect(result.sql).toContain('ALTER TABLE "public"."auth_role"');
        expect(result.sql).toContain('-- DROP TABLE "public"."audit_log";');
        const out = await json([
            'diff',
            '--conn',
            '测试库',
            '--out',
            '变更.sql',
        ]);
        expect(out.sql).toBeUndefined();
        expect(written['d:/work/变更.sql']).toContain('ALTER TABLE');
    });

    it('query：只用授权连接，限制行数，--out 按扩展名导出', async () => {
        queryRequests.length = 0;
        expect(
            (await run(['query', 'select 1', '--conn', '生产库'])).code
        ).toBe(3);
        expect((await run(['query', '--conn', '测试库'])).code).toBe(2);
        expect(
            (
                await run([
                    'query',
                    'select 1',
                    '--conn',
                    '测试库',
                    '--limit',
                    '0',
                ])
            ).code
        ).toBe(2);
        const tooMany = await run([
            'query',
            'select 1',
            '--conn',
            '测试库',
            '--limit',
            '50001',
        ]);
        expect(tooMany.code).toBe(2);
        expect(tooMany.stderr).toContain('--out');
        const badExt = await run([
            'query',
            'select 1',
            '--conn',
            '测试库',
            '--out',
            '结果.txt',
        ]);
        expect(badExt.code).toBe(2);
        expect(queryRequests).toEqual([]);

        const result = await json([
            'query',
            'select role_id, role_name from auth_role',
            '--conn',
            '测试库',
            '--limit',
            '3',
        ]);
        expect(result).toEqual({
            connection: '测试库',
            database: 'risk',
            columns: ['role_id', 'role_name'],
            rowCount: 3,
            more: true,
            ms: 12,
            rows: sampleRows.slice(0, 3),
        });
        expect(queryRequests[0]).toEqual({
            scope: 'project-proj1',
            projectId: 'proj1',
            connection: '测试库',
            databaseType: 'postgresql',
            sql: 'select role_id, role_name from auth_role',
            limit: 3,
        });

        const table = await run([
            'query',
            'select 1',
            '--conn',
            '测试库',
            '--format',
            'table',
        ]);
        expect(table.stdout).toContain('role_id | role_name');
        expect(table.stdout).toContain('角色5');
        expect(table.stdout).toContain('5 行');

        const denied = await run([
            'query',
            'delete from auth_role',
            '--conn',
            '测试库',
        ]);
        expect(denied.code).toBe(3);
        expect(denied.stderr).toContain('只读');

        const noFile = await run([
            'query',
            '--sql-file',
            '统计.sql',
            '--conn',
            '测试库',
        ]);
        expect(noFile.code).toBe(1);
        const withFile = {
            ...files(),
            'd:/work/统计.sql': 'select * from auth_role',
        };
        const r = await run(
            [
                'query',
                '--sql-file',
                '统计.sql',
                '--conn',
                '测试库',
                '--out',
                '结果.xlsx',
            ],
            withFile
        );
        expect(r.code).toBe(0);
        expect(JSON.parse(r.stdout)).toMatchObject({
            file: 'd:/work/结果.xlsx',
            format: 'xlsx',
            rows: 5,
        });
        expect(queryRequests.at(-1)).toMatchObject({
            sql: 'select * from auth_role',
            file: 'd:/work/结果.xlsx',
            format: 'xlsx',
        });
        const exists = await run(
            ['query', 'select 1', '--conn', '测试库', '--out', '统计.sql'],
            withFile
        );
        expect(exists.code).toBe(2);
    });
});
