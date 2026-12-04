import { databaseTypeToLabelMap } from '@/lib/databases';
import { DatabaseType } from '@/lib/domain/database-type';

export const databaseTypeLabel = (type: DatabaseType) =>
    type === DatabaseType.GENERIC ? '通用' : databaseTypeToLabelMap[type];
