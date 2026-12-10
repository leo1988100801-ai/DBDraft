import type { DatabaseType } from '@/lib/domain/database-type';
import type { DatabaseConnection } from '@/lib/desktop/desktop-bridge';
import {
    profileToConnection,
    type ConnectionProfile,
} from '@/lib/desktop/connection-profiles';
import { toProjectConnection } from '@/lib/desktop/project/project-file';

/**
 * 查询和对象树用的连接：带只读标记，密码由主进程按连接标识填入。
 * PostgreSQL 浏览连接默认库以外的库时传 database。
 */
export const queryConnection = (
    databaseType: DatabaseType,
    profile: ConnectionProfile,
    database?: string
): DatabaseConnection => ({
    ...profileToConnection(databaseType, profile),
    ...(database ? { database } : {}),
    readOnly: toProjectConnection(profile).readOnly,
});
