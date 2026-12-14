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
    /** 本机是否保存了密码、是否允许命令行使用；不返回密码。 */
    connectionStatus?: (
        scope: string,
        connections: ProjectConnection[]
    ) => Record<string, CliConnectionStatus | undefined>;
}
