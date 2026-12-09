import type { DatabaseType } from '@/lib/domain/database-type';
import { databaseIndexTypes } from '@/lib/domain/db-index';

export const indexGridColumns = (databaseType: DatabaseType) =>
    databaseIndexTypes[databaseType]
        ? 'grid grid-cols-[minmax(160px,1fr)_minmax(220px,1.6fr)_110px_48px_minmax(180px,1.6fr)_40px] items-center gap-x-2'
        : 'grid grid-cols-[minmax(160px,1fr)_minmax(220px,1.6fr)_48px_minmax(180px,1.6fr)_40px] items-center gap-x-2';
