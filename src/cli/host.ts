import type { ExplainResult } from '@/lib/desktop/desktop-bridge';
import type { ProjectConnection } from '@/lib/desktop/project/project-file';
import type { Diagram } from '@/lib/domain/diagram';
import type { AgentEnv, McpCommand } from './agent-targets';

export interface CliConnectionStatus {
    hasPassword: boolean;
    /** 跳板机密码或私钥口令已保存 */
    hasSshSecret?: boolean;
    cli: boolean;
    stale: boolean;
}

/** 命令行核心需要主进程提供的能力；核心本身不直接碰文件系统和系统加密存储。 */
export interface CliHost extends CliProjectHost {
    version: string;
    /** desktop：随 DBDraft 安装的命令行；server：Linux 服务器版，没有界面，授权和密码都在终端里完成。 */
    edition?: 'desktop' | 'server';
    /** 本机启动 dbdraft mcp 的完整命令（给 agent-config 用） */
    mcpCommand?: () => McpCommand;
    /** 计算各 Agent 工具配置位置用的本机信息 */
    agentEnv?: () => AgentEnv;
    cwd: string;
    resolvePath: (base: string, target: string) => string;
    readText: (file: string) => string;
    exists: (file: string) => boolean;
    listDir: (dir: string) => string[];
    /** 写导出文件（不是项目文件）；目录不存在时自动创建。 */
    writeFile: (file: string, data: string | Uint8Array) => void;
    /** 本机是否保存了密码、是否允许命令行使用；不返回密码。 */
    connectionStatus?: (
        scope: string,
        connections: ProjectConnection[]
    ) => Record<string, CliConnectionStatus | undefined>;
    /**
     * 用本机保存的密码执行读结构脚本，返回元数据 JSON。
     * 主进程会再检查一次“允许命令行使用”，没有授权或没有密码时报错。
     */
    fetchMetadata?: (request: {
        scope: string;
        connection: ProjectConnection;
        databaseType: string;
        query: string;
    }) => Promise<string>;
    /**
     * 执行一条只读查询，最多取 limit 行。主进程会再检查授权和只读，
     * 用只读会话执行，并把这次执行记进项目的执行历史（标注“命令行”）。
     */
    query?: (request: CliQueryRequest & { limit: number }) => Promise<{
        columns: { name: string; kind?: string }[];
        rows: unknown[][];
        more: boolean;
        ms: number;
    }>;
    /** 把一条只读查询的全部结果流式写进文件；同样记进执行历史。 */
    exportQuery?: (
        request: CliQueryRequest & {
            file: string;
            format: string;
            options?: Record<string, unknown>;
        }
    ) => Promise<{ rows: number; bytes: number; ms: number; full?: boolean }>;
    /** 只取一条语句的执行计划（不带 ANALYZE，不执行）；同样记进执行历史。 */
    explain?: (request: CliQueryRequest) => Promise<ExplainResult>;
    /** 停下正在执行的查询或导出（dbdraft mcp 收到取消通知时）。 */
    cancelRunning?: () => void;
}

export interface CliProjectHost {
    /**
     * 在终端里让用户输入连接密码（不回显），输入了就加密存到本机并返回 true；
     * 不是交互终端或没输入时返回 false。密码只留在主进程里。
     */
    askPassword?: (request: {
        scope: string;
        connectionId: string;
        label: string;
        /** 输入的是跳板机密码或私钥口令 */
        ssh?: boolean;
    }) => Promise<boolean>;
    /** 在终端里让用户输入一行（回显）；不是交互终端时得到 null。只有服务器版有。 */
    confirm?: (label: string) => Promise<string | null>;
    /** 开启或关闭“允许命令行使用”，记下授权时的连接条件。只有服务器版有。 */
    setCliGrant?: (request: {
        scope: string;
        connection: ProjectConnection;
        allow: boolean;
    }) => void;
    /** 把旧项目里连接的密码和仍有效的命令行授权复制给新项目的连接（AI 授权不复制）。 */
    copyConnection?: (request: {
        from: { scope: string; connection: ProjectConnection };
        to: { scope: string; connection: ProjectConnection };
    }) => { password: boolean; cli: boolean };
    /** 删掉某个连接在本机的密码和授权（建项目失败时清理）。 */
    forgetConnection?: (request: {
        scope: string;
        connectionId: string;
    }) => void;
    /** 项目是否正在 DBDraft 界面里打开。 */
    projectOpenInGui?: (file: string) => boolean;
    /**
     * 写项目文件：界面正打开时以退出码 3 拒绝；已存在时 overwrite 为 true 才覆盖，
     * 覆盖前默认留一份带时间的备份。
     */
    writeProject?: (request: {
        file: string;
        content: string;
        overwrite: boolean;
        backup?: boolean;
    }) => { backup?: string };
    /** 用图形界面打开项目。 */
    openInGui?: (file: string) => void;
    /** 解析建表语句，结果和界面“从 SQL 文件导入”相同。 */
    importSql?: (request: {
        sql: string;
        databaseType: string;
    }) => Promise<
        Pick<
            Diagram,
            'tables' | 'relationships' | 'dependencies' | 'customTypes'
        >
    >;
}

export interface CliQueryRequest {
    scope: string;
    projectId: string;
    projectName?: string;
    connection: ProjectConnection;
    databaseType: string;
    sql: string;
}
