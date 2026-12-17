import type { DatabaseType } from '@/lib/domain/database-type';
import { desktopBridge } from '@/lib/desktop/desktop-bridge';
import {
    isProductionProfile,
    type ConnectionProfile,
} from '@/lib/desktop/connection-profiles';
import { toProjectConnection } from '@/lib/desktop/project/project-file';

/**
 * 生产连接（没有设为只读）上执行写语句前要输入连接名。
 * 看不懂的语句（如手写的 BEGIN）也按写语句处理。
 */
export const needsProdConfirm = async (
    databaseType: DatabaseType,
    profile: ConnectionProfile,
    sql: string
) => {
    if (!isProductionProfile(profile)) return false;
    if (toProjectConnection(profile).readOnly) return false;
    const write = desktopBridge?.write;
    if (!write) return true;
    try {
        return (await write.plan({ databaseType, sql })).writes;
    } catch {
        return true;
    }
};
