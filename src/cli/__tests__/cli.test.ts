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
import {
    mcpOptions,
    runCli,
    secretEnvName,
    startMcp,
    type CliHost,
} from '../index';
import { MCP_DEFAULT_PORT, MCP_TOOL_NAMES } from '../mcp';
import { runAiTool } from '@/lib/ai/ai-tools';
import { importSql } from '../sql-import-entry';
import { parseProject } from '@/lib/desktop/project/project-file';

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

/** 项目写入相关的假实现：记录调用，可设定“用户输入了密码”“界面正打开”。 */
const fake = {
    typed: false,
    openInGui: new Set<string>(),
    calls: [] as { name: string; [key: string]: unknown }[],
};

const host = (files: Record<string, string>, cwd = 'd:/work'): CliHost => ({
    version: '3.0.0-test',
    cwd,
    writeFile: (file, data) => {
        written[file] = data;
    },
    askPassword: async ({ scope, connectionId, label }) => {
        fake.calls.push({ name: 'askPassword', scope, connectionId, label });
        return fake.typed;
    },
    copyConnection: ({ from, to }) => {
        fake.calls.push({
            name: 'copyConnection',
            from: from.scope,
            to: to.scope,
            connection: to.connection.name,
        });
        return { password: true, cli: true };
    },
    forgetConnection: ({ scope }) => {
        fake.calls.push({ name: 'forgetConnection', scope });
    },
    projectOpenInGui: (file) => fake.openInGui.has(file),
    writeProject: ({ file, content, overwrite, backup = true }) => {
        if (file in files && !overwrite) {
            throw Object.assign(new Error('文件已存在'), { exitCode: 2 });
        }
        const existed = file in files;
        written[file] = content;
        files[file] = content;
        return existed && backup ? { backup: `${file}.bak` } : {};
    },
    openInGui: (file) => {
        fake.calls.push({ name: 'openInGui', file });
    },
    importSql: ({ sql, databaseType }) => importSql({ sql, databaseType }),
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
    explain: async ({ connection, ...request }) => {
        queryRequests.push({ ...request, connection: connection.name });
        if (/^\s*bad/i.test(request.sql)) {
            return {
                statement: request.sql,
                analyze: false,
                ms: 1,
                error: '语法错误',
            };
        }
        return {
            statement: request.sql,
            analyze: false,
            ms: 5,
            format: 'json',
            root: {
                label: 'Hash Join',
                rows: 120,
                cost: 35.5,
                details: ['Hash Cond: (a.role_id = b.role_id)'],
                children: [
                    {
                        label: 'Seq Scan',
                        object: 'auth_role',
                        rows: 20000,
                        fullScan: true,
                        details: [],
                        children: [],
                    },
                    {
                        label: 'Index Scan',
                        object: 'auth_user_role_pkey',
                        rows: 3,
                        details: [],
                        children: [],
                    },
                ],
            },
        };
    },
    resolvePath: (base, target) =>
        target === '..'
            ? base.replace(/\/[^/]*$/, '')
            : /^[a-z]:\//i.test(target)
              ? target
              : `${base}/${target}`,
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
        expect(() => parseArgs(['--password', 'x'], defs)).toThrow(
            '不支持用参数传密码'
        );
        expect(() => parseArgs(['--PWD=x'], defs)).toThrow(
            '不支持用参数传密码'
        );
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

    it('explain：只用授权连接，返回缩进的计划文字和全表扫描数', async () => {
        queryRequests.length = 0;
        expect(
            (await run(['explain', 'select 1', '--conn', '生产库'])).code
        ).toBe(3);
        expect((await run(['explain', '--conn', '测试库'])).code).toBe(2);
        expect(queryRequests).toEqual([]);

        const result = await json([
            'explain',
            'update auth_role set role_name = 1',
            '--conn',
            '测试库',
        ]);
        expect(result).toMatchObject({
            connection: '测试库',
            database: 'risk',
            ms: 5,
            fullScans: 1,
        });
        expect(result.plan).toContain('全表扫描 1 处');
        expect(result.plan).toContain('- Hash Join (估算 120 行，成本 35.5)');
        expect(result.plan).toContain(
            '  - Seq Scan on auth_role (估算 20K 行) [全表扫描]'
        );
        expect(result.plan).toContain('    Hash Cond:');
        expect(queryRequests[0]).toEqual({
            scope: 'project-proj1',
            projectId: 'proj1',
            projectName: '权限',
            connection: '测试库',
            databaseType: 'postgresql',
            sql: 'update auth_role set role_name = 1',
        });

        const bad = await run(['explain', 'bad sql', '--conn', '测试库']);
        expect(bad.code).not.toBe(0);
        expect(bad.stderr).toContain('语法错误');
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
            projectName: '权限',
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

    const resetFake = () => {
        fake.typed = false;
        fake.openInGui.clear();
        fake.calls.length = 0;
        metadataRequests.length = 0;
    };

    it('new：空白项目、--force 覆盖前备份、参数检查', async () => {
        resetFake();
        const f = files();
        const created = await runCli(
            ['new', '订单.dbm', '--db', 'postgresql'],
            host(f)
        );
        expect(created.code).toBe(0);
        const data = JSON.parse(created.stdout);
        expect(data).toMatchObject({
            file: 'd:/work/订单.dbm',
            name: '订单',
            databaseType: 'postgresql',
            tableCount: 0,
            connections: [],
        });
        const project = parseProject(written['d:/work/订单.dbm'] as string);
        expect(project.diagram.databaseType).toBe('postgresql');

        const again = await runCli(
            ['new', '订单.dbm', '--db', 'postgresql'],
            host(f)
        );
        expect(again.code).toBe(2);
        expect(again.stderr).toContain('--force');
        const forced = await runCli(
            ['new', '订单.dbm', '--db', 'mysql', '--force'],
            host(f)
        );
        expect(JSON.parse(forced.stdout).backup).toBe('d:/work/订单.dbm.bak');

        for (const argv of [
            ['new'],
            ['new', '订单.txt', '--db', 'postgresql'],
            ['new', '新.dbm'],
            ['new', '新.dbm', '--db', 'access'],
        ]) {
            expect((await runCli(argv, host(f))).code).toBe(2);
        }
        fake.openInGui.add('d:/work/订单.dbm');
        const open = await runCli(
            ['new', '订单.dbm', '--db', 'mysql', '--force'],
            host(f)
        );
        expect(open.code).toBe(3);
        expect(open.stderr).toContain('关闭');
    });

    it('new --from-ddl：解析建表语句', async () => {
        resetFake();
        const f = {
            ...files(),
            'd:/work/建表.sql': [
                'CREATE TABLE users (id bigint PRIMARY KEY, name varchar(50));',
                'CREATE TABLE orders (id bigint PRIMARY KEY, user_id bigint REFERENCES users(id));',
            ].join('\n'),
            'd:/work/空.sql': 'select 1;',
        };
        const r = await runCli(
            ['new', '订单.dbm', '--db', 'postgresql', '--from-ddl', '建表.sql'],
            host(f)
        );
        expect(r.stderr).toBe('');
        expect(JSON.parse(r.stdout)).toMatchObject({
            tableCount: 2,
            relationshipCount: 1,
        });
        const empty = await runCli(
            ['new', '空.dbm', '--db', 'postgresql', '--from-ddl', '空.sql'],
            host(f)
        );
        expect(empty.code).toBe(1);
        expect(empty.stderr).toContain('CREATE TABLE');
    });

    it('new --from-conn：从已有项目复制已授权的连接并读库结构', async () => {
        resetFake();
        const f = files();
        const denied = await runCli(
            ['new', '新.dbm', '--from-conn', '生产库', '--project', '权限.dbm'],
            host(f)
        );
        expect(denied.code).toBe(3);
        expect(fake.calls).toEqual([]);

        const r = await runCli(
            ['new', '新.dbm', '--from-conn', '测试库', '--project', '权限.dbm'],
            host(f)
        );
        expect(r.stderr).toBe('');
        const data = JSON.parse(r.stdout);
        expect(data).toMatchObject({
            databaseType: 'postgresql',
            tableCount: 2,
            connections: [
                {
                    name: '测试库',
                    env: 'test',
                    allowCli: true,
                    passwordSaved: true,
                },
            ],
        });
        const project = parseProject(written['d:/work/新.dbm'] as string);
        expect(project.id).not.toBe('proj1');
        expect(project.connections[0].id).not.toBe('c1');
        expect(fake.calls[0]).toEqual({
            name: 'copyConnection',
            from: 'project-proj1',
            to: `project-${project.id}`,
            connection: '测试库',
        });
        expect(metadataRequests).toEqual([
            { scope: `project-${project.id}`, connection: '测试库' },
        ]);
        expect(
            (
                await runCli(
                    [
                        'new',
                        '新2.dbm',
                        '--from-conn',
                        '测试库',
                        '--project',
                        '权限.dbm',
                        '--db',
                        'mysql',
                    ],
                    host(f)
                )
            ).code
        ).toBe(2);
    });

    it('new --from-conn --conn-file：配置文件不能写密码，密码只在终端输入', async () => {
        resetFake();
        const ini = [
            '; 测试用',
            '[测试库]',
            'type = postgresql',
            'host = 10.0.0.9',
            'user = reader',
            'database = risk',
            'env = test',
            'readonly = true',
            '',
            '[另一个]',
            'type = mysql',
            'host = 10.0.0.8',
        ].join('\r\n');
        const f = {
            ...files(),
            'd:/work/连接.ini': `\uFEFF${ini}`,
            'd:/work/带密码.ini': '[库]\nhost = h\npassword = x',
        };
        const noTty = await runCli(
            [
                'new',
                'a.dbm',
                '--from-conn',
                '测试库',
                '--conn-file',
                '连接.ini',
            ],
            host(f)
        );
        expect(noTty.stderr).toBe('');
        const a = JSON.parse(noTty.stdout);
        expect(a).toMatchObject({
            tableCount: 0,
            connections: [
                {
                    name: '测试库',
                    host: '10.0.0.9',
                    port: '5432',
                    readOnly: true,
                    allowCli: false,
                    passwordSaved: false,
                },
            ],
        });
        expect(a.notes.join()).toContain('没有输入密码');
        expect(metadataRequests).toEqual([]);
        expect(fake.calls[0]).toMatchObject({ name: 'askPassword' });
        expect(String(fake.calls[0].label)).toContain('reader@10.0.0.9:5432');

        fake.typed = true;
        const typed = await runCli(
            [
                'new',
                'b.dbm',
                '--from-conn',
                '测试库',
                '--conn-file',
                '连接.ini',
            ],
            host(f)
        );
        expect(JSON.parse(typed.stdout)).toMatchObject({
            tableCount: 2,
            connections: [{ passwordSaved: true, allowCli: false }],
        });
        expect(metadataRequests).toHaveLength(1);

        const secret = await runCli(
            ['new', 'c.dbm', '--from-conn', '库', '--conn-file', '带密码.ini'],
            host(f)
        );
        expect(secret.code).toBe(3);
        expect(secret.stderr).toContain('不能写密码');
        const missing = await runCli(
            ['new', 'c.dbm', '--from-conn', '没有', '--conn-file', '连接.ini'],
            host(f)
        );
        expect(missing.code).toBe(2);
        expect(missing.stderr).toContain('测试库、另一个');
    });

    it('conn add：加连接、密码只在终端输入、不开启授权', async () => {
        resetFake();
        const f = files();
        const r = await runCli(
            [
                'conn',
                'add',
                '--name',
                '预发库',
                '--host',
                '10.0.0.3',
                '--user',
                'reader',
                '--database',
                'risk',
                '--env',
                'staging',
            ],
            host(f)
        );
        expect(r.stderr).toBe('');
        expect(JSON.parse(r.stdout)).toMatchObject({
            project: 'd:/work/权限.dbm',
            connection: {
                name: '预发库',
                env: 'staging',
                readOnly: false,
                port: '5432',
            },
            passwordSaved: false,
            allowCli: false,
        });
        const project = parseProject(f['d:/work/权限.dbm']);
        expect(project.connections.map((c) => c.name)).toEqual([
            '测试库',
            '生产库',
            '预发库',
        ]);
        expect(
            (
                await runCli(
                    ['conn', 'add', '--name', '预发库', '--host', 'h'],
                    host(f)
                )
            ).code
        ).toBe(2);
        expect((await runCli(['conn', 'list'], host(f))).code).toBe(2);
        expect(
            (
                await runCli(
                    [
                        'conn',
                        'add',
                        '--name',
                        'x',
                        '--host',
                        'h',
                        '--env',
                        'qa',
                    ],
                    host(f)
                )
            ).code
        ).toBe(2);
        fake.openInGui.add('d:/work/权限.dbm');
        const open = await runCli(
            ['conn', 'add', '--name', '新', '--host', 'h'],
            host(f)
        );
        expect(open.code).toBe(3);
    });

    it('conn password：在终端里输入并保存，不是交互终端时报错', async () => {
        resetFake();
        fake.typed = true;
        const r = await runCli(['conn', 'password', '生产库'], host(files()));
        expect(r.stderr).toBe('');
        expect(JSON.parse(r.stdout)).toMatchObject({
            connection: '生产库',
            passwordSaved: true,
            allowCli: false,
        });
        expect(fake.calls).toEqual([
            expect.objectContaining({
                name: 'askPassword',
                scope: 'project-proj1',
                connectionId: 'c2',
            }),
        ]);
        fake.typed = false;
        const none = await runCli(
            ['conn', 'password', '生产库'],
            host(files())
        );
        expect(none.code).toBe(2);
        expect(none.stderr).toContain('交互终端');
        const missing = await runCli(['conn', 'password', '无'], host(files()));
        expect(missing.code).toBe(2);
    });

    it('conn allow、deny：桌面版拒绝，服务器版要输入连接名确认', async () => {
        resetFake();
        const desktop = await runCli(
            ['conn', 'allow', '生产库'],
            host(files())
        );
        expect(desktop.code).toBe(2);
        expect(desktop.stderr).toContain('DBDraft 的连接设置');

        const prompts: string[] = [];
        let answer: string | null = '生产库';
        const server = (f: Record<string, string>): CliHost => ({
            ...host(f),
            edition: 'server',
            confirm: async (label) => {
                prompts.push(label);
                return answer;
            },
            setCliGrant: ({ scope, connection, allow }) => {
                fake.calls.push({
                    name: 'setCliGrant',
                    scope,
                    connection: connection.name,
                    allow,
                });
            },
        });
        const ok = await runCli(['conn', 'allow', '生产库'], server(files()));
        expect(ok.stderr).toBe('');
        expect(JSON.parse(ok.stdout)).toMatchObject({
            connection: '生产库',
            allowCli: true,
        });
        expect(prompts[0]).toContain('生产环境');
        expect(prompts[0]).toContain('请输入连接名「生产库」确认');
        expect(fake.calls).toEqual([
            {
                name: 'setCliGrant',
                scope: 'project-proj1',
                connection: '生产库',
                allow: true,
            },
        ]);

        fake.calls.length = 0;
        answer = '测试库';
        const wrong = await runCli(
            ['conn', 'allow', '生产库'],
            server(files())
        );
        expect(wrong.code).toBe(3);
        answer = null;
        const noTty = await runCli(
            ['conn', 'allow', '生产库'],
            server(files())
        );
        expect(noTty.code).toBe(3);
        expect(noTty.stderr).toContain('交互终端');
        expect(fake.calls).toEqual([]);

        const deny = await runCli(['conn', 'deny', '测试库'], server(files()));
        expect(JSON.parse(deny.stdout)).toMatchObject({ allowCli: false });
        expect(fake.calls).toEqual([
            expect.objectContaining({ connection: '测试库', allow: false }),
        ]);
        expect(prompts).toHaveLength(3);
    });

    it('服务器版：连接不可用时提示 conn allow、conn password 和环境变量名', async () => {
        resetFake();
        const server = { ...host(files()), edition: 'server' as const };
        const info = JSON.parse((await runCli(['info'], server)).stdout);
        expect(info.connections[1]).toMatchObject({
            name: '生产库',
            passwordEnv: 'DBDRAFT_PASSWORD_c2',
        });
        expect(secretEnvName('a-b.c', 'ssh')).toBe('DBDRAFT_SSH_SECRET_a_b_c');
        const r = await runCli(
            ['query', 'select 1', '--conn', '生产库'],
            server
        );
        expect(r.code).toBe(3);
        expect(r.stderr).toContain('dbdraft conn allow 生产库');
        const desktopInfo = JSON.parse(
            (await runCli(['info'], host(files()))).stdout
        );
        expect(desktopInfo.connections[1].passwordEnv).toBeUndefined();
    });

    it('open：用图形界面打开项目', async () => {
        resetFake();
        const r = await runCli(['open', '权限.dbm'], host(files()));
        expect(JSON.parse(r.stdout)).toEqual({
            file: 'd:/work/权限.dbm',
            opened: true,
        });
        expect(fake.calls).toEqual([
            { name: 'openInGui', file: 'd:/work/权限.dbm' },
        ]);
        expect((await runCli(['open', '没有.dbm'], host(files()))).code).toBe(
            2
        );
    });

    it('agent-init：新建、追加、更新 DBDraft 段落，原有内容不变', async () => {
        const f: Record<string, string> = files();
        const agents = 'd:/work/AGENTS.md';
        const init = async () => {
            const r = await run(['agent-init'], f);
            expect(r.stderr).toBe('');
            if (agents in written) f[agents] = String(written[agents]);
            return JSON.parse(r.stdout).action;
        };
        delete written[agents];
        expect(await init()).toBe('created');
        const section = f[agents];
        expect(section).toContain('`权限.dbm`');
        expect(section).toContain('postgresql，2 张表');
        expect(section).toContain('业务域 权限（1）');
        expect(section).toContain('测试库（测试）、生产库（生产，只读）');
        expect(section).not.toMatch(/10\.0\.0|reader|命令行可用/);
        delete written[agents];
        expect(await init()).toBe('unchanged');
        expect(written[agents]).toBeUndefined();

        f[agents] = '# 说明\r\n\r\n自己写的内容\r\n';
        expect(await init()).toBe('appended');
        expect(f[agents].startsWith('# 说明\r\n\r\n自己写的内容\r\n\r\n')).toBe(
            true
        );
        expect(f[agents]).not.toMatch(/[^\r]\n/);

        f[agents] =
            f[agents].replace('业务域 权限（1）', '旧内容') + '\r\n结尾\r\n';
        expect(await init()).toBe('updated');
        expect(f[agents]).toContain('业务域 权限（1）');
        expect(f[agents]).not.toContain('旧内容');
        expect(f[agents].endsWith('<!-- dbdraft:end -->\r\n\r\n结尾\r\n')).toBe(
            true
        );
        expect(f[agents].match(/dbdraft:begin/g)).toHaveLength(1);
    });

    it('skill：带头部信息和版本，列出 MCP 工具与命令的对照', async () => {
        const r = await run(['skill']);
        expect(r.code).toBe(0);
        expect(r.stdout.startsWith('---\nname: dbdraft\ndescription: ')).toBe(
            true
        );
        expect(r.stdout).toContain('dbdraft-skill-version: 3.0.0-test');
        for (const tool of MCP_TOOL_NAMES) {
            expect(r.stdout).toContain(`\`${tool}\``);
        }
        expect(r.stdout).toContain('允许命令行使用');
    });

    const configHost = (): CliHost => ({
        ...host(files()),
        mcpCommand: () => ({
            command: 'C:\\DBDraft\\node.exe',
            args: ['C:\\DBDraft\\dbdraft.cjs', 'mcp'],
        }),
        agentEnv: () => ({
            home: 'C:\\Users\\u',
            appData: 'C:\\Users\\u\\AppData\\Roaming',
            platform: 'win32',
            join: (...parts) => parts.join('\\'),
            exists: () => false,
        }),
    });

    it('agent-config：不写工具时给出标准 MCP 配置、Skill 位置和支持的工具', async () => {
        const r = await runCli(['agent-config'], configHost());
        expect(r.code).toBe(0);
        const data = JSON.parse(r.stdout);
        expect(JSON.parse(data.standard)).toEqual({
            mcpServers: {
                dbdraft: {
                    command: 'C:\\DBDraft\\node.exe',
                    args: ['C:\\DBDraft\\dbdraft.cjs', 'mcp'],
                },
            },
        });
        expect(data.skill.map((s: { dir: string }) => s.dir)).toEqual([
            'C:\\Users\\u\\.agents\\skills\\dbdraft',
            'C:\\Users\\u\\.claude\\skills\\dbdraft',
        ]);
        expect(data.tools.map((t: { id: string }) => t.id)).toContain('codex');

        const text = await runCli(
            ['agent-config', '--format', 'table'],
            configHost()
        );
        expect(text.stdout).toContain('标准 MCP 配置');
        expect(text.stdout).toContain(
            '- codex：Codex，C:\\Users\\u\\.codex\\config.toml'
        );
    });

    it('agent-config <工具>：给出配置文件位置和这个工具格式的内容；工具名写错时报错', async () => {
        const codex = JSON.parse(
            (await runCli(['agent-config', 'codex'], configHost())).stdout
        );
        expect(codex.file).toBe('C:\\Users\\u\\.codex\\config.toml');
        expect(codex.snippet).toBe(
            '[mcp_servers.dbdraft]\ncommand = "C:\\\\DBDraft\\\\node.exe"\nargs = ["C:\\\\DBDraft\\\\dbdraft.cjs", "mcp"]'
        );
        expect(codex.skill.map((s: { label: string }) => s.label)).toEqual([
            '通用位置',
        ]);

        const claude = JSON.parse(
            (await runCli(['agent-config', 'claude-code'], configHost())).stdout
        );
        expect(JSON.parse(claude.snippet).mcpServers.dbdraft.type).toBe(
            'stdio'
        );
        expect(claude.skill.map((s: { label: string }) => s.label)).toEqual([
            'Claude Code',
        ]);

        const desktop = await runCli(
            ['agent-config', 'claude-desktop', '--format', 'table'],
            configHost()
        );
        expect(desktop.stdout).toContain('不支持本机 Skill');

        const wrong = await runCli(['agent-config', 'foo'], configHost());
        expect(wrong.code).toBe(2);
        expect(wrong.stderr).toContain('没有这个工具：foo');
    });

    it('agent-config：宿主没提供本机信息时用 PATH 上的 dbdraft', async () => {
        const data = JSON.parse(
            (await runCli(['agent-config', 'cursor'], host(files()))).stdout
        );
        expect(JSON.parse(data.snippet).mcpServers.dbdraft).toEqual({
            command: 'dbdraft',
            args: ['mcp'],
        });
    });
});

describe('dbdraft mcp', () => {
    const session = (
        args = ['--project', 'd:/work/权限.dbm'],
        f: Record<string, string> = files()
    ) => startMcp(args, host(f, 'd:/other'));
    let seq = 0;
    const request = async (
        s: ReturnType<typeof startMcp>,
        method: string,
        params?: Record<string, unknown>
    ) => {
        const reply = (await s.handle({
            jsonrpc: '2.0',
            id: ++seq,
            method,
            params,
        })) as { result?: Record<string, unknown>; error?: unknown };
        return reply;
    };
    const call = async (
        s: ReturnType<typeof startMcp>,
        name: string,
        args: Record<string, unknown> = {}
    ) => {
        const reply = await request(s, 'tools/call', {
            name,
            arguments: args,
        });
        const result = reply.result as {
            content: { type: string; text: string }[];
            isError: boolean;
        };
        return { text: result.content[0].text, isError: result.isError };
    };

    it('启动参数：--project 必须存在，不接受其他参数', () => {
        expect(() => session(['--project', 'd:/work/没有.dbm'])).toThrow(
            /找不到项目文件/
        );
        expect(() => session(['--conn', 'x'])).toThrow(/不认识的选项/);
        expect(() => session(['多余'])).toThrow(/不接受参数/);
        expect(() => session([])).not.toThrow();
    });

    it('初始化、工具列表、未知方法和通知', async () => {
        const s = session();
        const init = await request(s, 'initialize', {
            protocolVersion: '2025-03-26',
        });
        expect(init.result).toMatchObject({
            protocolVersion: '2025-03-26',
            serverInfo: { name: 'dbdraft', version: '3.0.0-test' },
            capabilities: { tools: { listChanged: false } },
        });
        expect(String(init.result?.instructions)).toContain('允许命令行使用');
        const tools = (await request(s, 'tools/list')).result?.tools as {
            name: string;
            inputSchema: { type: string; properties: object };
            annotations: { readOnlyHint: boolean };
        }[];
        expect(tools.map((t) => t.name)).toEqual(MCP_TOOL_NAMES);
        expect(MCP_TOOL_NAMES).toEqual(
            expect.arrayContaining([
                'get_diagram_overview',
                'get_tables',
                'search_schema',
                'search_memory',
                'list_connections',
                'get_db_schema',
                'run_query',
                'explain_query',
                'new_project',
                'export_query',
            ])
        );
        for (const name of [
            'propose_changes',
            'propose_sql',
            'remember',
            'delegate_to_agent',
        ]) {
            expect(MCP_TOOL_NAMES).not.toContain(name);
        }
        for (const t of tools) {
            expect(t.inputSchema.type).toBe('object');
            if (t.name !== 'new_project') {
                expect(t.inputSchema.properties).toHaveProperty('project');
            }
        }
        expect(
            tools.find((t) => t.name === 'run_query')?.annotations.readOnlyHint
        ).toBe(true);
        expect(await request(s, 'resources/list')).toMatchObject({
            error: { code: -32601 },
        });
        expect(
            await request(s, 'tools/call', { name: 'propose_changes' })
        ).toMatchObject({ error: { code: -32602 } });
        expect(
            await s.handle({
                jsonrpc: '2.0',
                method: 'notifications/initialized',
            })
        ).toBeNull();
    });

    it('读设计的工具与内置 AI 的同名工具结果相同', async () => {
        const s = session();
        const diagram = parseProject(files()['d:/work/权限.dbm']).diagram;
        const context = { diagram, addProposal: () => 0 };
        expect(
            (await call(s, 'get_tables', { tables: ['auth_role'] })).text
        ).toBe(
            runAiTool('get_tables', { tables: ['auth_role'] }, context).text
        );
        expect((await call(s, 'get_diagram_overview')).text).toBe(
            runAiTool('get_diagram_overview', {}, context).text
        );
        const found = JSON.parse(
            (await call(s, 'search_schema', { query: '岗位' })).text
        );
        expect(found.results[0].table).toBe('public.auth_role');
        expect(
            (await call(s, 'search_memory', { query: '金额' })).text
        ).toContain('numeric(18,2)');
        expect(JSON.parse((await call(s, 'get_rules')).text).rules).toBe(
            '表名用小写加下划线'
        );
        const missing = await call(s, 'get_tables', { tables: [] });
        expect(missing.isError).toBe(true);
    });

    it('没有默认项目时要传 project；相对路径按 --project 的目录解析', async () => {
        const bare = session([]);
        const r = await call(bare, 'get_rules');
        expect(r).toMatchObject({ isError: true });
        expect(r.text).toContain('请传 project');
        expect(
            (await call(bare, 'get_rules', { project: 'd:/work/权限.dbm' }))
                .isError
        ).toBe(false);
        const s = session();
        expect(
            (await call(s, 'get_rules', { project: '权限.dbm' })).isError
        ).toBe(false);
    });

    it('连接：只列出允许命令行使用的连接，不含地址和账号', async () => {
        const s = session();
        const data = JSON.parse((await call(s, 'list_connections')).text);
        expect(data.connections).toEqual([
            {
                name: '测试库',
                databaseType: 'postgresql',
                env: 'test',
                readOnly: false,
                database: 'risk',
            },
        ]);
        expect(data.unavailable).toEqual([
            {
                name: '生产库',
                reason: '没有在 DBDraft 里勾选“允许命令行使用”',
            },
        ]);
        expect(JSON.stringify(data)).not.toMatch(/10\.0\.0|reader/);
    });

    it('执行计划：返回计划文字，未授权连接被拒绝', async () => {
        queryRequests.length = 0;
        const s = session();
        const r = await call(s, 'explain_query', {
            connection: '测试库',
            sql: 'select * from auth_role',
        });
        expect(r.isError).toBe(false);
        const data = JSON.parse(r.text);
        expect(data.fullScans).toBe(1);
        expect(data.plan).toContain('[全表扫描]');
        expect(queryRequests.at(-1)).toMatchObject({
            sql: 'select * from auth_role',
            connection: '测试库',
        });
        const denied = await call(s, 'explain_query', {
            connection: '生产库',
            sql: 'select 1',
        });
        expect(denied.isError).toBe(true);
        expect(denied.text).toContain('允许命令行使用');
    });

    it('查询：默认 200 行、最多 1000 行，写语句和未授权连接被拒绝', async () => {
        queryRequests.length = 0;
        const s = session();
        const r = await call(s, 'run_query', {
            connection: '测试库',
            sql: '-- 注释开头\nselect * from auth_role',
            summary: '看角色',
        });
        expect(r.isError).toBe(false);
        expect(JSON.parse(r.text)).toMatchObject({
            columns: ['role_id', 'role_name'],
            rowCount: 5,
        });
        expect(queryRequests.at(-1)).toMatchObject({
            limit: 200,
            sql: '-- 注释开头\nselect * from auth_role',
            connection: '测试库',
        });
        await call(s, 'run_query', {
            connection: '测试库',
            sql: 'select 1',
            limit: 2,
        });
        expect(queryRequests.at(-1)).toMatchObject({ limit: 2 });
        const tooMany = await call(s, 'run_query', {
            connection: '测试库',
            sql: 'select 1',
            limit: 1001,
        });
        expect(tooMany).toMatchObject({ isError: true });
        expect(tooMany.text).toContain('export_query');
        const write = await call(s, 'run_query', {
            connection: '测试库',
            sql: 'delete from auth_role',
        });
        expect(write).toEqual({
            text: '命令行只能执行只读查询（被拒绝）',
            isError: true,
        });
        const denied = await call(s, 'run_query', {
            connection: '生产库',
            sql: 'select 1',
        });
        expect(denied.isError).toBe(true);
        expect(denied.text).toContain('允许命令行使用');
        expect(denied.text).toContain('（被拒绝）');
        const unknown = await call(s, 'run_query', {
            connection: '没有',
            sql: 'select 1',
        });
        expect(unknown.text).toBe(
            '项目里没有名为「没有」的连接，可用的连接见 list_connections（参数有误）'
        );
        const exported = await call(s, 'export_query', {
            connection: '测试库',
            sql: 'select * from auth_role',
            out: '角色.csv',
        });
        expect(JSON.parse(exported.text)).toMatchObject({
            file: 'd:/work/角色.csv',
            format: 'csv',
            rows: 5,
        });
    });

    it('真实库结构、比较、导出', async () => {
        const s = session();
        const schemaList = JSON.parse(
            (await call(s, 'get_db_schema', { connection: '测试库' })).text
        );
        expect(schemaList.tableCount).toBe(2);
        const one = JSON.parse(
            (
                await call(s, 'get_db_schema', {
                    connection: '测试库',
                    tables: ['auth_role'],
                })
            ).text
        );
        expect(one.tables[0].fields).toHaveLength(3);
        const diffData = JSON.parse(
            (await call(s, 'compare_db', { connection: '测试库' })).text
        );
        expect(diffData.summary.dbOnlyTables).toBe(1);
        expect(diffData.sql).toContain('ALTER TABLE');
        const ddlData = JSON.parse(
            (await call(s, 'export_ddl', { tables: ['auth_role'] })).text
        );
        expect(ddlData.tableCount).toBe(1);
        const dictData = JSON.parse(
            (await call(s, 'export_dict', { out: 'd:/work/字典.docx' })).text
        );
        expect(dictData.file).toBe('d:/work/字典.docx');
    });

    it('启动时没指定项目：每次传 project，相对路径按项目所在目录解析', async () => {
        const s = session([]);
        const missing = await call(s, 'get_rules');
        expect(missing.isError).toBe(true);
        expect(missing.text).toContain('请传 project');
        const dict = await call(s, 'export_dict', {
            project: 'd:/work/权限.dbm',
            out: '字典2.docx',
        });
        expect(JSON.parse(dict.text).file).toBe('d:/work/字典2.docx');
    });

    it('新建项目、从当前项目复制连接、打开', async () => {
        fake.calls.length = 0;
        const f = files();
        const s = session(undefined, f);
        const blank = await call(s, 'new_project', {
            file: '新.dbm',
            database_type: 'mysql',
        });
        expect(JSON.parse(blank.text)).toMatchObject({
            file: 'd:/work/新.dbm',
            databaseType: 'mysql',
        });
        const copied = await call(s, 'new_project', {
            file: 'd:/work/复制.dbm',
            from_conn: '测试库',
        });
        expect(copied.isError).toBe(false);
        expect(JSON.parse(copied.text).tableCount).toBe(2);
        expect(JSON.parse(copied.text).connections[0]).toEqual(
            expect.objectContaining({ name: '测试库', allowCli: true })
        );
        expect(copied.text).not.toMatch(/10\.0\.0|reader|"port"/);
        expect(fake.calls).toContainEqual(
            expect.objectContaining({
                name: 'copyConnection',
                from: 'project-proj1',
            })
        );
        const again = await call(s, 'new_project', { file: '新.dbm' });
        expect(again.isError).toBe(true);
        expect(again.text).toContain('force');
        await call(s, 'open_project', { project: 'd:/work/复制.dbm' });
        expect(fake.calls.at(-1)).toEqual({
            name: 'openInGui',
            file: 'd:/work/复制.dbm',
        });
    });

    it('取消：正在执行的工具收到取消通知后不再回复', async () => {
        let cancelled = 0;
        let release: () => void = () => {};
        const h = host(files(), 'd:/other');
        h.cancelRunning = () => {
            cancelled++;
            release();
        };
        h.query = () =>
            new Promise((_, reject) => {
                release = () => reject(new Error('查询已取消'));
            });
        const s = startMcp(['--project', 'd:/work/权限.dbm'], h);
        const pending = s.handle({
            jsonrpc: '2.0',
            id: 'q1',
            method: 'tools/call',
            params: {
                name: 'run_query',
                arguments: { connection: '测试库', sql: 'select pg_sleep(60)' },
            },
        });
        await new Promise((r) => setTimeout(r, 10));
        await s.handle({
            jsonrpc: '2.0',
            method: 'notifications/cancelled',
            params: { requestId: 'q1' },
        });
        expect(await pending).toBeNull();
        expect(cancelled).toBe(1);
        expect((await request(s, 'ping')).result).toEqual({});
    });

    describe('远程方式（--dir）', () => {
        const remoteFiles = () => ({
            ...files(),
            'd:/srv/权限.dbm': serializeProject(makeProject()),
            'd:/srv/坏.dbm': '{',
            'd:/srv/说明.txt': 'x',
        });
        const remoteHost = (f: Record<string, string> = remoteFiles()) => {
            const h = host(f, 'd:/other');
            h.exists = (file) =>
                file in f ||
                Object.keys(f).some((k) => k.startsWith(`${file}/`));
            return h;
        };
        const remote = () => startMcp(['--dir', 'd:/srv'], remoteHost());

        it('参数：--http 要配 --dir，HTTP 选项要配 --http，令牌不能写在参数里', () => {
            const h = remoteHost();
            expect(mcpOptions(['--http', '--dir', 'd:/srv'], h)).toEqual({
                dir: 'd:/srv',
                http: { host: '127.0.0.1', port: MCP_DEFAULT_PORT },
            });
            expect(
                mcpOptions(
                    [
                        '--http',
                        '--dir',
                        'd:/srv',
                        '--host',
                        '0.0.0.0',
                        '--port',
                        '9000',
                        '--token-file',
                        'token.txt',
                    ],
                    h
                ).http
            ).toEqual({
                host: '0.0.0.0',
                port: 9000,
                tokenFile: 'd:/other/token.txt',
            });
            expect(() => mcpOptions(['--http'], h)).toThrow(/--dir/);
            expect(() => mcpOptions(['--port', '9000'], h)).toThrow(
                /--port 要和 --http 一起用/
            );
            expect(() =>
                mcpOptions(['--http', '--dir', 'd:/srv', '--port', '0'], h)
            ).toThrow(/1 到 65535/);
            expect(() => mcpOptions(['--dir', 'd:/没有'], h)).toThrow(
                /找不到项目目录/
            );
            expect(() =>
                mcpOptions(
                    ['--dir', 'd:/srv', '--project', 'd:/work/权限.dbm'],
                    h
                )
            ).toThrow(/只能用一个/);
            for (const name of ['--token', '--api-key', '--bearer']) {
                expect(() =>
                    mcpOptions(['--http', '--dir', 'd:/srv', name, 'abc'], h)
                ).toThrow(/不支持用参数传访问令牌/);
            }
        });

        it('工具列表：多出 list_projects，去掉写文件、新建和打开界面的工具，全部只读', async () => {
            const s = remote();
            const init = await request(s, 'initialize', {});
            expect(String(init.result?.instructions)).toContain(
                'list_projects'
            );
            const tools = (await request(s, 'tools/list')).result?.tools as {
                name: string;
                inputSchema: { properties: Record<string, unknown> };
                annotations: { readOnlyHint: boolean };
            }[];
            const names = tools.map((t) => t.name);
            expect(names[0]).toBe('list_projects');
            for (const hidden of [
                'export_query',
                'export_dict',
                'new_project',
                'open_project',
            ]) {
                expect(names).not.toContain(hidden);
            }
            expect(names).toEqual(
                expect.arrayContaining([
                    'run_query',
                    'export_ddl',
                    'compare_db',
                ])
            );
            for (const t of tools) {
                expect(t.inputSchema.properties).not.toHaveProperty('out');
                expect(t.inputSchema.properties).not.toHaveProperty('force');
                expect(t.annotations.readOnlyHint).toBe(true);
            }
            expect(
                await request(s, 'tools/call', {
                    name: 'new_project',
                    arguments: {},
                })
            ).toMatchObject({ error: { code: -32602 } });
        });

        it('list_projects 只列开放目录里的 .dbm，读不了的标出来', async () => {
            const { projects } = JSON.parse(
                (await call(remote(), 'list_projects')).text
            ) as { projects: Record<string, unknown>[] };
            expect(projects.map((p) => p.name)).toEqual(['坏', '权限']);
            expect(projects[0]).toEqual({
                name: '坏',
                error: '项目文件读取失败',
            });
            expect(projects[1]).toMatchObject({ name: '权限' });
            expect(projects[1].tableCount).toBeGreaterThan(0);
        });

        it('project 只能写项目名，不能写路径，也不能写到文件', async () => {
            const s = remote();
            const ok = await call(s, 'get_diagram_overview', {
                project: '权限',
            });
            expect(ok.isError).toBe(false);
            expect(
                (await call(s, 'get_diagram_overview', { project: '权限.dbm' }))
                    .isError
            ).toBe(false);
            for (const bad of [
                'd:/work/权限',
                '../work/权限',
                '..\\work\\权限',
                '.hidden',
                'd:权限',
            ]) {
                const r = await call(s, 'get_diagram_overview', {
                    project: bad,
                });
                expect(r).toEqual({
                    text: 'project 只能写项目名（见 list_projects），不能写路径',
                    isError: true,
                });
            }
            expect(
                await call(s, 'get_diagram_overview', { project: '没有' })
            ).toMatchObject({
                text: expect.stringContaining('没有名为「没有」的项目'),
                isError: true,
            });
            expect(await call(s, 'get_diagram_overview')).toEqual({
                text: '请传 project（项目名，见 list_projects）',
                isError: true,
            });
            const out = await call(s, 'export_ddl', {
                project: '权限',
                out: 'd:/tmp/x.sql',
            });
            expect(out.isError).toBe(true);
            expect(out.text).toContain('远程方式不能把结果写到服务器上的文件');
            const ddl = await call(s, 'export_ddl', { project: '权限' });
            expect(ddl.isError).toBe(false);
            expect(ddl.text).toMatch(/CREATE TABLE/i);
        });
    });
});
