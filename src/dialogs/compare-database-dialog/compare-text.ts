import type {
    FieldChangeKind,
    TableDiffRow,
    TableDiffStatus,
} from '@/lib/desktop/schema-compare';

export const statusText: Record<TableDiffStatus, string> = {
    same: '一致',
    changed: '有差异',
    designOnly: '仅模型有',
    dbOnly: '仅数据库有',
};

export const statusClass: Record<TableDiffStatus, string> = {
    same: 'bg-muted text-muted-foreground',
    changed:
        'bg-yellow-100 text-yellow-800 dark:bg-yellow-950 dark:text-yellow-300',
    designOnly: 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300',
    dbOnly: 'bg-green-100 text-green-700 dark:bg-green-950 dark:text-green-300',
};

export const changeText: Record<FieldChangeKind, string> = {
    type: '类型',
    nullable: '可空',
    default: '默认值',
    comments: '注释',
    primaryKey: '主键',
    unique: '唯一',
};

export const describeRow = (row: TableDiffRow): string => {
    if (row.status === 'same') return '';
    if (row.status === 'designOnly') {
        return `数据库中没有这张表（${row.fieldsDesignOnly} 个字段）`;
    }
    if (row.status === 'dbOnly') {
        return `模型中没有这张表（${row.fieldsDbOnly} 个字段）`;
    }
    const parts: string[] = [];
    if (row.fieldsDesignOnly)
        parts.push(`模型多 ${row.fieldsDesignOnly} 个字段`);
    if (row.fieldsDbOnly) parts.push(`数据库多 ${row.fieldsDbOnly} 个字段`);
    if (row.fieldsChanged) parts.push(`${row.fieldsChanged} 个字段定义不同`);
    if (row.commentChanged) parts.push('表注释不同');
    if (row.indexesChanged) parts.push('索引不同');
    return parts.join('，');
};

/** Splits a table comment into a short display name and the remaining description. */
export const splitComment = (comment?: string | null) => {
    const text = (comment ?? '').trim();
    if (!text) return { title: '', description: '' };
    const match = /^(.{1,30}?)[，,;；:：。\n（(]\s*([\s\S]*)$/.exec(text);
    if (!match) return { title: text, description: '' };
    return {
        title: match[1].trim(),
        description: match[2].replace(/[）)]$/, '').trim(),
    };
};

/** What "数据库 → 模型" does for a row */
export const toModelText = (row: TableDiffRow) =>
    row.status === 'dbOnly'
        ? '加入模型'
        : row.status === 'designOnly'
          ? '从模型删除'
          : '用数据库结构覆盖模型';

/** What "模型 → 数据库" does for a row */
export const toDatabaseText = (row: TableDiffRow) =>
    row.status === 'designOnly'
        ? '在数据库中建表'
        : row.status === 'dbOnly'
          ? '删除数据库表（不会自动执行）'
          : '把模型改动执行到数据库';
