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

const host = (files: Record<string, string>, cwd = 'd:/work'): CliHost => ({
    version: '3.0.0-test',
    cwd,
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
});
