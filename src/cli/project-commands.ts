import { databaseTypeToLabelMap } from '@/lib/databases';
import { DatabaseType } from '@/lib/domain/database-type';
import {
    directConnectDefaults,
    isFileDatabase,
} from '@/lib/desktop/desktop-bridge';
import { CONNECTION_ENVS, isConnectionEnv } from '@/lib/desktop/connection-env';
import {
    createProjectFile,
    serializeProject,
    toProjectConnection,
    type ProjectConnection,
    type ProjectFile,
} from '@/lib/desktop/project/project-file';
import { generateId } from '@/lib/utils';
import { CliError, EXIT } from './args';
import type { CliCommand, CliContext } from './commands';
import { DIRECT_TYPES, readDatabaseSchema } from './db-commands';
import type { CliHost } from './host';
import { iniBool, parseIni, pickSection } from './ini';
import {
    connectionTarget,
    ENV_LABEL,
    requireConnection,
    resolveProjectPath,
} from './project';
import { str } from './util';

const DB_TYPES = Object.values(DatabaseType) as string[];

const scopeOf = (project: { id: string }) => `project-${project.id}`;

const connectionView = (c: ProjectConnection) => ({
    name: c.name,
    env: c.env,
    readOnly: c.readOnly,
    host: c.host,
    port: c.port,
    user: c.user,
    database: c.database,
    ssl: !!c.ssl,
    ...(c.ssh?.host
        ? { ssh: `${c.ssh.user}@${c.ssh.host}:${c.ssh.port || 22}` }
        : {}),
});

const parseDbType = (value: string) => {
    if (!value) return undefined;
    const type = value.toLowerCase();
    if (!DB_TYPES.includes(type)) {
        throw new CliError(
            `不支持的数据库类型：${value}。可用：${DB_TYPES.join('、')}`,
            EXIT.USAGE
        );
    }
    return type as DatabaseType;
};

const requireDirect = (type: DatabaseType) => {
    if (!DIRECT_TYPES.has(type)) {
        throw new CliError(
            `${databaseTypeToLabelMap[type]} 不支持直接连接数据库，可用：${[...DIRECT_TYPES].join('、')}`,
            EXIT.USAGE
        );
    }
};

interface ConnectionSpec {
    name: string;
    host: string;
    port?: string;
    user?: string;
    database?: string;
    ssl?: boolean;
    env?: string;
    readOnly?: boolean;
}

const buildConnection = (
    spec: ConnectionSpec,
    databaseType: DatabaseType
): ProjectConnection => {
    if (!spec.name.trim()) throw new CliError('连接名不能为空', EXIT.USAGE);
    if (!spec.host?.trim()) {
        throw new CliError(`连接「${spec.name}」缺少主机地址`, EXIT.USAGE);
    }
    if (spec.env !== undefined && !isConnectionEnv(spec.env)) {
        throw new CliError(
            `环境只能是 ${CONNECTION_ENVS.join('、')}`,
            EXIT.USAGE
        );
    }
    if (spec.port && !/^\d{1,5}$/.test(spec.port)) {
        throw new CliError('端口要写数字', EXIT.USAGE);
    }
    const defaults = directConnectDefaults[databaseType];
    return toProjectConnection({
        id: generateId(),
        name: spec.name.trim(),
        host: spec.host.trim(),
        port: spec.port || (defaults?.port ? String(defaults.port) : ''),
        user: spec.user ?? defaults?.user ?? '',
        database: spec.database ?? defaults?.database ?? '',
        ssl: !!spec.ssl,
        env: spec.env,
        readOnly: spec.readOnly,
    });
};

/** 从 .ini 里读一个连接；type 写了的话要和项目的数据库类型一致。 */
const connectionFromIni = (host: CliHost, fileOption: string, name: string) => {
    const file = host.resolvePath(host.cwd, fileOption);
    if (!host.exists(file)) {
        throw new CliError(`找不到连接配置文件：${file}`, EXIT.USAGE);
    }
    const [section, values] = pickSection(
        parseIni(host.readText(file), file),
        name,
        file
    );
    return {
        type: parseDbType(values.type ?? ''),
        spec: {
            name: section,
            host: values.host ?? '',
            port: values.port,
            user: values.user,
            database: values.database,
            ssl: iniBool(values.ssl, 'ssl'),
            env: values.env,
            readOnly: iniBool(values.readonly ?? values.read_only, 'readonly'),
        } satisfies ConnectionSpec,
    };
};

const passwordLabel = (c: ProjectConnection) =>
    `请输入连接「${c.name}」（${c.user}@${c.host}:${c.port}）的密码，不会显示：`;

const assertNotOpen = (host: CliHost, file: string) => {
    if (host.projectOpenInGui?.(file)) {
        throw new CliError(
            `项目正在 DBDraft 里打开：${file}。请先在界面里关闭这个项目再执行`,
            EXIT.DENIED
        );
    }
};

const requireWriter = (host: CliHost) => {
    if (!host.writeProject) throw new CliError('当前环境不能写项目文件');
    return host.writeProject;
};

const CONN_FILE = {
    name: 'conn-file',
    value: '<连接.ini>',
    description:
        '手写的连接配置文件，每段一个连接（段名即连接名），不能写密码；格式见 dbdraft guide',
};

const newProject: CliCommand = {
    name: 'new',
    summary:
        '新建项目：空白、从建表语句（--from-ddl）或从数据库读结构（--from-conn）',
    args: [
        {
            name: '文件.dbm',
            description: '新项目的路径',
            required: true,
        },
    ],
    options: [
        {
            name: 'db',
            value: '<类型>',
            description: `数据库类型：${DB_TYPES.join('、')}；从连接新建时可不写`,
        },
        { name: 'name', value: '<项目名>', description: '默认用文件名' },
        {
            name: 'from-ddl',
            value: '<文件.sql>',
            description: '从建表语句（CREATE TABLE）导入表结构',
        },
        {
            name: 'from-conn',
            value: '<连接名>',
            description:
                '读这个连接的库结构建出设计。连接来自 --project 指定的已有项目（须已允许命令行使用，密码和命令行授权一并复制），或来自 --conn-file（在终端输入密码）',
        },
        CONN_FILE,
        {
            name: 'force',
            description: '文件已存在时覆盖（覆盖前在同目录留一份带时间的备份）',
        },
    ],
    output: '{ file, name, databaseType, tableCount, relationshipCount, connections: [{ name, env, readOnly, host, port, database, allowCli, passwordSaved }], backup?, notes }',
    examples: [
        'dbdraft new 订单.dbm --db postgresql',
        'dbdraft new 订单.dbm --db mysql --from-ddl 建表.sql',
        'dbdraft new 新订单.dbm --from-conn 测试库 --project 订单.dbm',
        'dbdraft new 新订单.dbm --from-conn 测试库 --conn-file 连接.ini',
    ],
    run: async (ctx) => {
        const { host, options, positionals } = ctx;
        const target = positionals[0];
        if (!target) {
            throw new CliError(
                '请写新项目的文件名，如 dbdraft new 订单.dbm --db postgresql',
                EXIT.USAGE
            );
        }
        if (!target.toLowerCase().endsWith('.dbm')) {
            throw new CliError('项目文件要以 .dbm 结尾', EXIT.USAGE);
        }
        const file = host.resolvePath(host.cwd, target);
        if (host.exists(file) && !options.force) {
            throw new CliError(
                `文件已存在：${file}。要覆盖请加 --force（会先留一份备份）`,
                EXIT.USAGE
            );
        }
        assertNotOpen(host, file);
        const write = requireWriter(host);
        const ddl = str(options['from-ddl']);
        const fromConn = str(options['from-conn']);
        const connFile = str(options['conn-file']);
        if (ddl && fromConn) {
            throw new CliError(
                '--from-ddl 和 --from-conn 只能用一个',
                EXIT.USAGE
            );
        }
        if (connFile && !fromConn) {
            throw new CliError(
                '--conn-file 要和 --from-conn 一起用，指定用文件里的哪个连接',
                EXIT.USAGE
            );
        }
        const dbOption = parseDbType(str(options.db));
        const name =
            str(options.name) ||
            target
                .replace(/\\/g, '/')
                .split('/')
                .pop()!
                .replace(/\.dbm$/i, '');
        const notes: string[] = [];

        let databaseType = dbOption;
        let source:
            | {
                  kind: 'project';
                  scope: string;
                  connection: ProjectConnection;
              }
            | { kind: 'ini'; connection: ProjectConnection }
            | undefined;
        if (fromConn && connFile) {
            const { type, spec } = connectionFromIni(host, connFile, fromConn);
            if (type && dbOption && type !== dbOption) {
                throw new CliError(
                    `配置文件里的类型是 ${type}，和 --db ${dbOption} 不一致`,
                    EXIT.USAGE
                );
            }
            databaseType = type ?? dbOption;
            if (!databaseType) {
                throw new CliError(
                    '请在配置文件里写 type 或加 --db 指定数据库类型',
                    EXIT.USAGE
                );
            }
            requireDirect(databaseType);
            source = {
                kind: 'ini',
                connection: buildConnection(spec, databaseType),
            };
        } else if (fromConn) {
            const old = ctx.project();
            const type = old.file.diagram.databaseType;
            if (dbOption && dbOption !== type) {
                throw new CliError(
                    `项目 ${old.path} 是 ${type}，和 --db ${dbOption} 不一致`,
                    EXIT.USAGE
                );
            }
            requireDirect(type);
            databaseType = type;
            source = {
                kind: 'project',
                scope: scopeOf(old.file),
                connection: requireConnection(host, old, fromConn),
            };
        }
        if (!databaseType) {
            throw new CliError(
                `请用 --db 指定数据库类型：${DB_TYPES.join('、')}`,
                EXIT.USAGE
            );
        }

        const project: ProjectFile = createProjectFile({ name, databaseType });
        const scope = scopeOf(project);

        if (ddl) {
            if (!host.importSql) throw new CliError('当前环境不能解析建表语句');
            const sqlFile = host.resolvePath(host.cwd, ddl);
            if (!host.exists(sqlFile)) {
                throw new CliError(
                    `找不到建表语句文件：${sqlFile}`,
                    EXIT.USAGE
                );
            }
            let imported;
            try {
                imported = await host.importSql({
                    sql: host.readText(sqlFile),
                    databaseType,
                });
            } catch (error) {
                throw new CliError(
                    `建表语句解析失败：${error instanceof Error ? error.message : String(error)}`
                );
            }
            if (!imported.tables?.length) {
                throw new CliError(
                    '文件里没有找到建表语句（CREATE TABLE），请确认文件内容和 --db 是否匹配'
                );
            }
            project.diagram = { ...project.diagram, ...imported };
        }

        let status = { password: false, cli: false };
        if (source) {
            const connection = {
                ...source.connection,
                id: generateId(),
            };
            project.connections = [connection];
            try {
                if (source.kind === 'project') {
                    if (!host.copyConnection) {
                        throw new CliError('当前环境不能复制连接');
                    }
                    status = host.copyConnection({
                        from: {
                            scope: source.scope,
                            connection: source.connection,
                        },
                        to: { scope, connection },
                    });
                } else if (isFileDatabase(databaseType)) {
                    status.password = true;
                } else {
                    status.password =
                        (await host.askPassword?.({
                            scope,
                            connectionId: connection.id,
                            label: passwordLabel(connection),
                        })) ?? false;
                }
                if (status.password) {
                    const { db } = await readDatabaseSchema({
                        host,
                        databaseType,
                        scope,
                        connection,
                    });
                    project.diagram = {
                        ...project.diagram,
                        tables: db.tables ?? [],
                        relationships: db.relationships ?? [],
                        dependencies: db.dependencies ?? [],
                        customTypes: db.customTypes ?? [],
                    };
                } else {
                    notes.push(
                        '没有输入密码（不是交互终端时无法输入），项目里只加了连接、没有表；请在 DBDraft 里打开项目、填写密码后从数据库导入'
                    );
                }
            } catch (error) {
                host.forgetConnection?.({ scope, connectionId: connection.id });
                throw error;
            }
        }

        let backup: string | undefined;
        try {
            ({ backup } = write({
                file,
                content: serializeProject(project),
                overwrite: !!options.force,
            }));
        } catch (error) {
            if (project.connections[0]) {
                host.forgetConnection?.({
                    scope,
                    connectionId: project.connections[0].id,
                });
            }
            throw error;
        }
        if (source && !status.cli) {
            notes.push(
                '新项目里的连接还没有允许命令行使用；要用 query、schema、diff，请在 DBDraft 里勾选“允许命令行使用”'
            );
        }
        const data = {
            file,
            name,
            databaseType,
            tableCount: project.diagram.tables?.length ?? 0,
            relationshipCount: project.diagram.relationships?.length ?? 0,
            connections: project.connections.map((c) => ({
                ...connectionView(c),
                user: undefined,
                allowCli: status.cli,
                passwordSaved: status.password,
            })),
            ...(backup ? { backup } : {}),
            notes,
        };
        return {
            data,
            text: [
                `已新建项目 ${file}（${databaseTypeToLabelMap[databaseType]}，${data.tableCount} 张表）`,
                ...data.connections.map(
                    (c) =>
                        `连接：${c.name}（${ENV_LABEL[c.env] ?? c.env}${c.readOnly ? '，只读' : ''}）${connectionTarget(c)}  ${c.allowCli ? '命令行可用' : '命令行未授权'}`
                ),
                backup ? `原文件已备份为 ${backup}` : '',
                ...notes,
            ]
                .filter(Boolean)
                .join('\n'),
        };
    },
};

const conn: CliCommand = {
    name: 'conn',
    summary:
        '管理项目里的连接。conn add：加一个连接，密码只能在终端里输入；加好后要在 DBDraft 里勾选“允许命令行使用”',
    project: true,
    args: [{ name: '子命令', description: '目前只有 add', required: true }],
    options: [
        {
            name: 'name',
            value: '<连接名>',
            description: '连接名；用 --conn-file 时是文件里的段名',
        },
        { name: 'host', value: '<主机>', description: '主机地址' },
        { name: 'port', value: '<端口>', description: '默认按数据库类型' },
        { name: 'user', value: '<用户名>', description: '登录用户' },
        { name: 'database', value: '<库名>', description: '默认库' },
        { name: 'ssl', description: '使用 SSL' },
        {
            name: 'env',
            value: `<${CONNECTION_ENVS.join('|')}>`,
            description: '环境；不写时按连接名推断',
            choices: [...CONNECTION_ENVS],
        },
        {
            name: 'read-only',
            description: '只读连接；不写时生产环境默认只读',
        },
        CONN_FILE,
    ],
    output: '{ project, connection: { name, env, readOnly, host, port, user, database, ssl }, passwordSaved, allowCli, notes }',
    examples: [
        'dbdraft conn add --name 测试库 --host 10.0.0.1 --user reader --database risk --env test --project 订单.dbm',
        'dbdraft conn add --conn-file 连接.ini --name 测试库',
    ],
    run: async (ctx: CliContext) => {
        const { host, options, positionals } = ctx;
        if (positionals[0] !== 'add') {
            throw new CliError(
                '用法：dbdraft conn add --name <连接名> --host <主机> ...',
                EXIT.USAGE
            );
        }
        const p = ctx.project();
        const databaseType = p.file.diagram.databaseType;
        requireDirect(databaseType);
        assertNotOpen(host, p.path);
        const write = requireWriter(host);
        const connFile = str(options['conn-file']);
        let spec: ConnectionSpec;
        if (connFile) {
            const picked = connectionFromIni(host, connFile, str(options.name));
            if (picked.type && picked.type !== databaseType) {
                throw new CliError(
                    `配置文件里的类型是 ${picked.type}，项目是 ${databaseType}`,
                    EXIT.USAGE
                );
            }
            spec = picked.spec;
        } else {
            spec = {
                name: str(options.name),
                host: str(options.host),
                port: str(options.port) || undefined,
                user:
                    typeof options.user === 'string' ? options.user : undefined,
                database:
                    typeof options.database === 'string'
                        ? options.database
                        : undefined,
                ssl: !!options.ssl,
                env: str(options.env) || undefined,
                readOnly: options['read-only'] ? true : undefined,
            };
            if (!spec.name) {
                throw new CliError('请用 --name 写连接名', EXIT.USAGE);
            }
        }
        const connection = buildConnection(spec, databaseType);
        const lower = connection.name.toLowerCase();
        if (p.file.connections.some((c) => c.name.toLowerCase() === lower)) {
            throw new CliError(
                `项目里已有名为「${connection.name}」的连接`,
                EXIT.USAGE
            );
        }
        const scope = scopeOf(p.file);
        const passwordSaved =
            isFileDatabase(databaseType) ||
            ((await host.askPassword?.({
                scope,
                connectionId: connection.id,
                label: passwordLabel(connection),
            })) ??
                false);
        try {
            write({
                file: p.path,
                content: serializeProject({
                    ...p.file,
                    updatedAt: new Date().toISOString(),
                    connections: [...p.file.connections, connection],
                }),
                overwrite: true,
                backup: false,
            });
        } catch (error) {
            host.forgetConnection?.({ scope, connectionId: connection.id });
            throw error;
        }
        const notes = [
            ...(passwordSaved
                ? []
                : [
                      '没有输入密码（不是交互终端时无法输入），请之后在 DBDraft 里填写',
                  ]),
            '要让命令行或 AI 使用这个连接，请在 DBDraft 里勾选“允许命令行使用”或“允许 AI 使用”',
        ];
        const data = {
            project: p.path,
            connection: connectionView(connection),
            passwordSaved,
            allowCli: false,
            notes,
        };
        return {
            data,
            text: [
                `已在 ${p.path} 加入连接 ${connection.name}（${ENV_LABEL[connection.env]}${connection.readOnly ? '，只读' : ''}）${connectionTarget(connection)}`,
                passwordSaved ? '密码已加密保存在本机' : '',
                ...notes,
            ]
                .filter(Boolean)
                .join('\n'),
        };
    },
};

const open: CliCommand = {
    name: 'open',
    summary: '用 DBDraft 图形界面打开项目（已经开着时在现有窗口里打开）',
    args: [
        {
            name: '文件.dbm',
            description:
                '要打开的项目；不写时用 --project 或当前目录里唯一的 .dbm',
        },
    ],
    output: '{ file, opened }',
    examples: ['dbdraft open 订单.dbm'],
    run: ({ host, options, positionals }) => {
        const file = positionals[0]
            ? host.resolvePath(host.cwd, positionals[0])
            : resolveProjectPath(host, options.project);
        if (!host.exists(file)) {
            throw new CliError(`找不到项目文件：${file}`, EXIT.USAGE);
        }
        if (!host.openInGui) throw new CliError('当前环境不能打开图形界面');
        host.openInGui(file);
        return {
            data: { file, opened: true },
            text: `已在 DBDraft 里打开 ${file}`,
        };
    },
};

export const PROJECT_FILE_COMMANDS = [newProject, conn, open];
