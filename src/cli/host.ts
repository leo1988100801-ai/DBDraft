import type { ProjectConnection } from '@/lib/desktop/project/project-file';

export interface CliConnectionStatus {
    hasPassword: boolean;
    cli: boolean;
    stale: boolean;
}

/** 命令行核心需要主进程提供的能力；核心本身不直接碰文件系统和系统加密存储。 */
export interface CliHost {
    version: string;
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
}
