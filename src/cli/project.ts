import {
    parseProject,
    type ProjectFile,
} from '@/lib/desktop/project/project-file';
import { isFileDatabase } from '@/lib/desktop/desktop-bridge';
import { CliError, EXIT } from './args';
import type { CliHost } from './host';

export interface LoadedProject {
    path: string;
    file: ProjectFile;
}

export const ENV_LABEL: Record<string, string> = {
    dev: '开发',
    test: '测试',
    staging: '预发',
    prod: '生产',
};

/** 没传 --project 时，当前目录里只有一个 .dbm 就用它。 */
export const resolveProjectPath = (
    host: CliHost,
    option: string | true | undefined
) => {
    if (typeof option === 'string') {
        return host.resolvePath(host.cwd, option);
    }
    const found = host
        .listDir(host.cwd)
        .filter((f) => f.toLowerCase().endsWith('.dbm'));
    if (found.length === 1) return host.resolvePath(host.cwd, found[0]);
    throw new CliError(
        found.length
            ? `当前目录有多个项目文件（${found.join('、')}），请用 --project 指定`
            : '请用 --project 指定项目文件（.dbm），当前目录下没有找到',
        EXIT.USAGE
    );
};

export const loadProject = (
    host: CliHost,
    option: string | true | undefined
): LoadedProject => {
    const path = resolveProjectPath(host, option);
    if (!host.exists(path)) {
        throw new CliError(`找不到项目文件：${path}`, EXIT.USAGE);
    }
    try {
        return { path, file: parseProject(host.readText(path)) };
    } catch (error) {
        throw new CliError(
            `读取项目文件失败：${error instanceof Error ? error.message : String(error)}`
        );
    }
};

/** 项目里的连接和本机的授权状态，不含账号和密码。 */
export const projectConnections = (host: CliHost, project: LoadedProject) => {
    const { file } = project;
    const status =
        host.connectionStatus?.(`project-${file.id}`, file.connections) ?? {};
    return file.connections.map((c) => {
        const s = status[c.id];
        const allowCli = !!s?.cli;
        // SQLite 连接的是本机文件，不需要密码。
        const passwordSaved =
            !!s?.hasPassword || isFileDatabase(file.diagram.databaseType);
        // 用密码登录的跳板机还要保存了跳板机密码；私钥可以没有口令。
        const sshReady =
            !c.ssh?.host || c.ssh.auth === 'key' || !!s?.hasSshSecret;
        return {
            name: c.name,
            env: c.env,
            readOnly: c.readOnly,
            host: c.host,
            port: c.port,
            database: c.database,
            ...(c.ssh?.host
                ? {
                      ssh: `${c.ssh.user}@${c.ssh.host}:${c.ssh.port || 22}`,
                      sshSecretSaved: !!s?.hasSshSecret,
                  }
                : {}),
            allowCli,
            passwordSaved,
            ...(s?.stale ? { grantStale: true } : {}),
            usable: allowCli && passwordSaved && sshReady,
            // 服务器版可以用环境变量提供密码，告诉用户变量名。
            ...(host.edition === 'server' &&
            !isFileDatabase(file.diagram.databaseType)
                ? {
                      passwordEnv: secretEnvName(c.id, 'password'),
                      ...(c.ssh?.host
                          ? { sshSecretEnv: secretEnvName(c.id, 'ssh') }
                          : {}),
                  }
                : {}),
        };
    });
};

/** 服务器版从环境变量取密码时的变量名：DBDRAFT_PASSWORD_<连接标识>、DBDRAFT_SSH_SECRET_<连接标识>。 */
export const secretEnvName = (id: string, kind: 'password' | 'ssh') =>
    `${kind === 'ssh' ? 'DBDRAFT_SSH_SECRET' : 'DBDRAFT_PASSWORD'}_${String(id).replace(/[^A-Za-z0-9_]/g, '_')}`;

export type ProjectConnectionInfo = ReturnType<
    typeof projectConnections
>[number];

/** 连接的地址：主机:端口/库，SQLite 是文件路径。 */
export const connectionTarget = (c: {
    host: string;
    port?: string | number;
    database?: string;
}) => (c.port ? `${c.host}:${c.port}/${c.database ?? ''}` : c.host);

/** 按 --conn 找项目里的连接，并确认命令行可以用它；不可用时以退出码 3 拒绝。 */
export const requireConnection = (
    host: CliHost,
    project: LoadedProject,
    name: string
) => {
    if (!name) {
        throw new CliError(
            '请用 --conn 指定连接名，可用的连接见 dbdraft info',
            EXIT.USAGE
        );
    }
    const wanted = name.trim().toLowerCase();
    const index = project.file.connections.findIndex(
        (c) => c.name.trim().toLowerCase() === wanted
    );
    if (index < 0) {
        throw new CliError(
            `项目里没有名为「${name}」的连接，可用的连接见 dbdraft info`,
            EXIT.USAGE
        );
    }
    const connection = project.file.connections[index];
    const problem = connectionProblem(
        projectConnections(host, project)[index],
        host
    );
    if (problem) {
        throw new CliError(`连接「${connection.name}」${problem}`, EXIT.DENIED);
    }
    return connection;
};

/** 连接不可用时给人看的原因；服务器版没有界面，提示用 conn allow、conn password 或环境变量。 */
export const connectionProblem = (
    c: ProjectConnectionInfo,
    host?: Pick<CliHost, 'edition'>
) => {
    if (host?.edition === 'server') {
        return c.grantStale
            ? `在授权后被改过，需要重新执行 dbdraft conn allow ${c.name}`
            : !c.allowCli
              ? `没有允许命令行使用，请执行 dbdraft conn allow ${c.name}`
              : !c.passwordSaved
                ? `本机没有保存密码，请执行 dbdraft conn password ${c.name}，或设置环境变量 ${c.passwordEnv}`
                : undefined;
    }
    return c.grantStale
        ? '在授权后被改过，需要在 DBDraft 里重新勾选“允许命令行使用”'
        : !c.allowCli
          ? '没有在 DBDraft 里勾选“允许命令行使用”'
          : !c.passwordSaved
            ? '本机没有保存密码，请在 DBDraft 里填写'
            : undefined;
};
