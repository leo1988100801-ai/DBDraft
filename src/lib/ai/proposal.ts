import type { DBTable } from '@/lib/domain/db-table';
import type { DBField } from '@/lib/domain/db-field';
import type { DBIndex } from '@/lib/domain/db-index';
import type { DBRelationship } from '@/lib/domain/db-relationship';
import { getTableIndexesWithPrimaryKey } from '@/lib/domain/db-index';
import { DatabaseType } from '@/lib/domain/database-type';
import {
    dataTypeMap,
    getPreferredSynonym,
} from '@/lib/data/data-types/data-types';
import { defaultSchemas } from '@/lib/data/default-schemas';
import { defaultTableColor } from '@/lib/colors';
import { generateId } from '@/lib/utils';

export interface AiFieldSpec {
    name: string;
    type: string;
    nullable?: boolean;
    primaryKey?: boolean;
    unique?: boolean;
    autoIncrement?: boolean;
    default?: string | null;
    comment?: string | null;
}

export interface AiIndexSpec {
    name?: string;
    columns: string[];
    unique?: boolean;
}

interface TableRef {
    table: string;
    schema?: string;
}

export type AiChange =
    | (TableRef & {
          action: 'create_table';
          comment?: string;
          group?: string;
          fields: AiFieldSpec[];
          indexes?: AiIndexSpec[];
      })
    | (TableRef & { action: 'drop_table' })
    | (TableRef & {
          action: 'update_table';
          newName?: string;
          comment?: string;
          group?: string;
      })
    | (TableRef & { action: 'add_field'; field: AiFieldSpec; after?: string })
    | (TableRef & {
          action: 'update_field';
          field: string;
          changes: Partial<AiFieldSpec> & { newName?: string };
      })
    | (TableRef & { action: 'drop_field'; field: string })
    | (TableRef & { action: 'add_index'; index: AiIndexSpec })
    | (TableRef & { action: 'drop_index'; name: string })
    | (TableRef & {
          /** `table.field` references `toTable.toField` (a foreign key). */
          action: 'add_relationship';
          field: string;
          toTable: string;
          toSchema?: string;
          toField?: string;
          oneToOne?: boolean;
          name?: string;
      })
    | (TableRef & {
          action: 'drop_relationship';
          field?: string;
          toTable?: string;
          name?: string;
      });

export type AiChangeAction = AiChange['action'];

export interface AiProposalItem {
    id: string;
    change: AiChange;
    label: string;
    detail: string;
    tableName: string;
}

export interface ApplyIssue {
    itemId: string;
    message: string;
}

const ACTIONS: AiChangeAction[] = [
    'create_table',
    'drop_table',
    'update_table',
    'add_field',
    'update_field',
    'drop_field',
    'add_index',
    'drop_index',
    'add_relationship',
    'drop_relationship',
];

const str = (value: unknown) =>
    typeof value === 'string' ? value.trim() : undefined;
const bool = (value: unknown) =>
    typeof value === 'boolean' ? value : undefined;
const nullableStr = (value: unknown) =>
    value === null ? null : typeof value === 'string' ? value : undefined;

/** Fields only keep the default expression; `ON UPDATE ...` has nowhere to go. */
const defaultStr = (value: unknown) => {
    const text = nullableStr(value);
    if (typeof text !== 'string') return text;
    const trimmed = text.replace(/\s+on\s+update\s+.*$/i, '').trim();
    return trimmed === '' && text.trim() !== '' ? undefined : trimmed;
};

const parseFieldSpec = (value: unknown): AiFieldSpec | string => {
    if (!value || typeof value !== 'object') return '字段定义必须是对象';
    const v = value as Record<string, unknown>;
    const name = str(v.name);
    const type = str(v.type);
    if (!name) return '字段缺少 name';
    if (!type) return `字段 ${name} 缺少 type`;
    return {
        name,
        type,
        nullable: bool(v.nullable),
        primaryKey: bool(v.primaryKey),
        unique: bool(v.unique),
        autoIncrement: bool(v.autoIncrement),
        default: defaultStr(v.default),
        comment: nullableStr(v.comment),
    };
};

const parseIndexSpec = (value: unknown): AiIndexSpec | string => {
    if (!value || typeof value !== 'object') return '索引定义必须是对象';
    const v = value as Record<string, unknown>;
    const columns = Array.isArray(v.columns)
        ? v.columns.map(str).filter((c): c is string => !!c)
        : [];
    if (columns.length === 0) return '索引缺少 columns';
    return { name: str(v.name), columns, unique: bool(v.unique) };
};

/** Turns the model's raw tool arguments into typed changes. */
export const parseChanges = (
    raw: unknown
): { changes: AiChange[]; errors: string[] } => {
    const errors: string[] = [];
    const changes: AiChange[] = [];
    if (!Array.isArray(raw) || raw.length === 0) {
        return { changes, errors: ['changes 必须是非空数组'] };
    }
    raw.forEach((item, i) => {
        const n = `第 ${i + 1} 项`;
        if (!item || typeof item !== 'object') {
            errors.push(`${n}不是对象`);
            return;
        }
        const v = item as Record<string, unknown>;
        const action = v.action as AiChangeAction;
        const table = str(v.table);
        const schema = str(v.schema) || undefined;
        if (!ACTIONS.includes(action)) {
            errors.push(`${n}的 action 无效：${String(v.action)}`);
            return;
        }
        if (!table) {
            errors.push(`${n}缺少 table`);
            return;
        }
        const ref = { table, schema };
        switch (action) {
            case 'create_table': {
                const fields = Array.isArray(v.fields)
                    ? v.fields.map(parseFieldSpec)
                    : [];
                const indexes = Array.isArray(v.indexes)
                    ? v.indexes.map(parseIndexSpec)
                    : [];
                const bad = [...fields, ...indexes].filter(
                    (f): f is string => typeof f === 'string'
                );
                if (fields.length === 0) bad.push('至少需要一个字段');
                if (bad.length) {
                    errors.push(`${n}（新增表 ${table}）：${bad.join('；')}`);
                    return;
                }
                changes.push({
                    action,
                    ...ref,
                    comment: str(v.comment),
                    group: str(v.group),
                    fields: fields as AiFieldSpec[],
                    indexes: indexes as AiIndexSpec[],
                });
                return;
            }
            case 'drop_table':
                changes.push({ action, ...ref });
                return;
            case 'update_table':
                changes.push({
                    action,
                    ...ref,
                    newName: str(v.newName),
                    comment:
                        typeof v.comment === 'string' ? v.comment : undefined,
                    group: typeof v.group === 'string' ? v.group : undefined,
                });
                return;
            case 'add_field': {
                const field = parseFieldSpec(v.field);
                if (typeof field === 'string') {
                    errors.push(`${n}：${field}`);
                    return;
                }
                changes.push({ action, ...ref, field, after: str(v.after) });
                return;
            }
            case 'update_field': {
                const field = str(v.field);
                const c = (v.changes ?? {}) as Record<string, unknown>;
                if (!field) {
                    errors.push(`${n}缺少 field（字段名）`);
                    return;
                }
                const updates = {
                    newName: str(c.newName),
                    type: str(c.type),
                    nullable: bool(c.nullable),
                    primaryKey: bool(c.primaryKey),
                    unique: bool(c.unique),
                    autoIncrement: bool(c.autoIncrement),
                    default: defaultStr(c.default),
                    comment: nullableStr(c.comment),
                };
                if (Object.values(updates).every((x) => x === undefined)) {
                    errors.push(
                        `${n}（修改字段 ${table}.${field}）没有要改的内容`
                    );
                    return;
                }
                changes.push({ action, ...ref, field, changes: updates });
                return;
            }
            case 'drop_field': {
                const field = str(v.field);
                if (!field) {
                    errors.push(`${n}缺少 field（字段名）`);
                    return;
                }
                changes.push({ action, ...ref, field });
                return;
            }
            case 'add_index': {
                const index = parseIndexSpec(v.index);
                if (typeof index === 'string') {
                    errors.push(`${n}：${index}`);
                    return;
                }
                changes.push({ action, ...ref, index });
                return;
            }
            case 'drop_index': {
                const name = str(v.name);
                if (!name) {
                    errors.push(`${n}缺少索引名 name`);
                    return;
                }
                changes.push({ action, ...ref, name });
                return;
            }
            case 'add_relationship': {
                const field = str(v.field);
                const toTable = str(v.toTable);
                if (!field || !toTable) {
                    errors.push(
                        `${n}（新增关系）需要 field（外键字段）和 toTable（被引用的表）`
                    );
                    return;
                }
                changes.push({
                    action,
                    ...ref,
                    field,
                    toTable,
                    toSchema: str(v.toSchema) || undefined,
                    toField: str(v.toField) || undefined,
                    oneToOne: bool(v.oneToOne),
                    name: str(v.name) || undefined,
                });
                return;
            }
            case 'drop_relationship': {
                const field = str(v.field) || undefined;
                const name = str(v.name) || undefined;
                if (!field && !name) {
                    errors.push(
                        `${n}（删除关系）需要 name（关系名）或 field（外键字段）`
                    );
                    return;
                }
                changes.push({
                    action,
                    ...ref,
                    field,
                    name,
                    toTable: str(v.toTable) || undefined,
                });
                return;
            }
        }
    });
    return { changes, errors };
};

const qualified = (c: TableRef) =>
    c.schema ? `${c.schema}.${c.table}` : c.table;

const describeField = (f: Partial<AiFieldSpec>) =>
    [
        f.type,
        f.primaryKey ? '主键' : '',
        f.nullable === false ? '非空' : f.nullable ? '可空' : '',
        f.unique ? '唯一' : '',
        f.autoIncrement ? '自增' : '',
        f.default != null ? `默认 ${f.default}` : '',
        f.comment ? `「${f.comment}」` : '',
    ]
        .filter(Boolean)
        .join('，');

export const describeChange = (
    change: AiChange
): { label: string; detail: string } => {
    const t = qualified(change);
    switch (change.action) {
        case 'create_table':
            return {
                label: `新增表 ${t}`,
                detail: [
                    change.comment,
                    `${change.fields.length} 个字段`,
                    change.indexes?.length
                        ? `${change.indexes.length} 个索引`
                        : '',
                    change.group ? `分组：${change.group}` : '',
                ]
                    .filter(Boolean)
                    .join('，'),
            };
        case 'drop_table':
            return { label: `删除表 ${t}`, detail: '表和它的关系都会删除' };
        case 'update_table':
            return {
                label: `修改表 ${t}`,
                detail: [
                    change.newName ? `重命名为 ${change.newName}` : '',
                    change.comment !== undefined
                        ? `备注：${change.comment || '（清空）'}`
                        : '',
                    change.group !== undefined
                        ? `分组：${change.group || '（未分组）'}`
                        : '',
                ]
                    .filter(Boolean)
                    .join('，'),
            };
        case 'add_field':
            return {
                label: `${t} 新增字段 ${change.field.name}`,
                detail: describeField(change.field),
            };
        case 'update_field':
            return {
                label: `修改字段 ${t}.${change.field}`,
                detail: [
                    change.changes.newName
                        ? `重命名为 ${change.changes.newName}`
                        : '',
                    describeField(change.changes),
                ]
                    .filter(Boolean)
                    .join('，'),
            };
        case 'drop_field':
            return { label: `删除字段 ${t}.${change.field}`, detail: '' };
        case 'add_index':
            return {
                label: `${t} 新增${change.index.unique ? '唯一' : ''}索引${change.index.name ? ` ${change.index.name}` : ''}`,
                detail: `(${change.index.columns.join(', ')})`,
            };
        case 'drop_index':
            return { label: `${t} 删除索引 ${change.name}`, detail: '' };
        case 'add_relationship': {
            const to = change.toSchema
                ? `${change.toSchema}.${change.toTable}`
                : change.toTable;
            return {
                label: `新增关系 ${t}.${change.field} → ${to}${change.toField ? `.${change.toField}` : ''}`,
                detail: [
                    change.oneToOne ? '一对一' : '多对一',
                    change.name ?? '',
                ]
                    .filter(Boolean)
                    .join('，'),
            };
        }
        case 'drop_relationship':
            return {
                label: `删除关系 ${change.name ?? `${t}.${change.field}`}`,
                detail: change.toTable ? `→ ${change.toTable}` : '',
            };
    }
};

export const buildProposalItems = (changes: AiChange[]): AiProposalItem[] =>
    changes.map((change) => ({
        id: generateId(),
        change,
        tableName: qualified(change),
        ...describeChange(change),
    }));

const sameName = (a?: string | null, b?: string | null) =>
    (a ?? '').toLowerCase() === (b ?? '').toLowerCase();

export const findTable = (
    tables: DBTable[],
    name: string,
    schema?: string
): DBTable | undefined => {
    let tableName = name;
    let schemaName = schema;
    if (!schemaName && name.includes('.')) {
        const dot = name.lastIndexOf('.');
        const candidate = tables.find((t) => sameName(t.name, name));
        if (candidate) return candidate;
        schemaName = name.slice(0, dot);
        tableName = name.slice(dot + 1);
    }
    const matches = tables.filter((t) => sameName(t.name, tableName));
    if (!schemaName) return matches[0];
    return matches.find((t) => sameName(t.schema, schemaName));
};

/** `varchar(64)` → base `varchar` and args `['64']`. */
const splitType = (type: string) => {
    const match = /^\s*([^(]+?)\s*(?:\((.*)\))?\s*$/.exec(type);
    return {
        base: (match?.[1] ?? type).trim(),
        args: match?.[2]
            ? match[2].split(',').map((a) => a.trim())
            : ([] as string[]),
    };
};

/** Maps a native type string onto DBDraft's field type attributes. */
export const fieldTypeFromString = (
    type: string,
    databaseType: DatabaseType
): Pick<DBField, 'type'> &
    Partial<
        Pick<DBField, 'characterMaximumLength' | 'precision' | 'scale'>
    > => {
    if (databaseType === DatabaseType.CLICKHOUSE) {
        return {
            type: {
                id: type.split(' ').join('_').toLowerCase(),
                name: type.trim(),
            },
        };
    }
    // DBDraft fields have no unsigned/zerofill flag, and the quoted
    // multi-word type would break DBML and SQL export.
    const cleaned = type.replace(/\s+\b(unsigned|signed|zerofill)\b/gi, '');
    const { base, args } = splitType(cleaned);
    const baseLower = base.toLowerCase();
    const known =
        getPreferredSynonym(baseLower, databaseType) ??
        dataTypeMap[databaseType].find((t) => t.name === baseLower);
    const dataType = known
        ? { id: known.id, name: known.name }
        : { id: baseLower.split(' ').join('_'), name: baseLower };
    const attrs = known?.fieldAttributes;
    const result: ReturnType<typeof fieldTypeFromString> = { type: dataType };
    if (args.length === 0) return result;
    if (attrs?.precision || attrs?.scale) {
        const precision = Number(args[0]);
        const scale = Number(args[1]);
        if (Number.isFinite(precision)) result.precision = precision;
        if (Number.isFinite(scale)) result.scale = scale;
        return result;
    }
    if (attrs?.hasCharMaxLength || !known) {
        if (args.length === 1) {
            result.characterMaximumLength = args[0];
            return result;
        }
    }
    if (!known) {
        result.type = { ...dataType, name: cleaned.trim().toLowerCase() };
    }
    return result;
};

/** The native type text shown to the model and the user. */
export const fieldTypeToString = (
    field: DBField,
    databaseType: DatabaseType
): string => {
    if (databaseType === DatabaseType.CLICKHOUSE) return field.type.name;
    if (field.characterMaximumLength) {
        return `${field.type.name}(${field.characterMaximumLength})`;
    }
    if (field.precision != null && field.scale != null) {
        return `${field.type.name}(${field.precision},${field.scale})`;
    }
    if (field.precision != null) {
        return `${field.type.name}(${field.precision})`;
    }
    return field.type.name;
};

const buildField = (
    spec: AiFieldSpec,
    databaseType: DatabaseType
): DBField => ({
    id: generateId(),
    name: spec.name,
    ...fieldTypeFromString(spec.type, databaseType),
    primaryKey: !!spec.primaryKey,
    unique: !!spec.unique || !!spec.primaryKey,
    nullable: spec.primaryKey ? false : (spec.nullable ?? true),
    ...(spec.autoIncrement ? { increment: true } : {}),
    ...(spec.default != null ? { default: spec.default } : {}),
    ...(spec.comment ? { comments: spec.comment } : {}),
    createdAt: Date.now(),
});

const buildIndex = (table: DBTable, spec: AiIndexSpec): DBIndex | string => {
    const fieldIds: string[] = [];
    for (const column of spec.columns) {
        const field = table.fields.find((f) => sameName(f.name, column));
        if (!field) return `索引字段 ${column} 不存在于表 ${table.name}`;
        fieldIds.push(field.id);
    }
    return {
        id: generateId(),
        name:
            spec.name ||
            `${spec.unique ? 'uk' : 'idx'}_${table.name}_${spec.columns.join('_')}`,
        unique: !!spec.unique,
        fieldIds,
        createdAt: Date.now(),
    };
};

const withPrimaryKeyIndex = (table: DBTable): DBTable => ({
    ...table,
    indexes: getTableIndexesWithPrimaryKey({ table }),
});

const TABLE_WIDTH = 224;
const NEW_TABLE_GAP = 80;

const nextTablePosition = (tables: DBTable[], placed: number) => {
    if (tables.length === 0) return { x: placed * 300, y: 0 };
    const right = Math.max(
        ...tables.map((t) => t.x + (t.width ?? TABLE_WIDTH))
    );
    const top = Math.min(...tables.map((t) => t.y));
    return { x: right + NEW_TABLE_GAP + placed * 300, y: top };
};

/**
 * Applies the selected items in order to a copy of the tables. Items that
 * fail (missing table, duplicate name, …) are skipped and reported; the
 * caller decides whether a partial result is acceptable.
 */
export const applyProposalItems = ({
    tables: input,
    relationships: inputRelationships = [],
    items,
    databaseType,
}: {
    tables: DBTable[];
    relationships?: DBRelationship[];
    items: AiProposalItem[];
    databaseType: DatabaseType;
}): {
    tables: DBTable[];
    relationships: DBRelationship[];
    issues: ApplyIssue[];
    touchedTableIds: string[];
} => {
    let tables = input.map((t) => ({ ...t }));
    let relationships = [...inputRelationships];
    const issues: ApplyIssue[] = [];
    const touched = new Set<string>();
    let placed = 0;
    const replace = (next: DBTable) => {
        tables = tables.map((t) => (t.id === next.id ? next : t));
        touched.add(next.id);
    };

    for (const item of items) {
        const change = item.change;
        const fail = (message: string) =>
            issues.push({ itemId: item.id, message });
        const table =
            change.action === 'create_table'
                ? undefined
                : findTable(tables, change.table, change.schema);
        if (change.action !== 'create_table' && !table) {
            fail(`表 ${qualified(change)} 不存在`);
            continue;
        }

        switch (change.action) {
            case 'create_table': {
                if (findTable(tables, change.table, change.schema)) {
                    fail(`表 ${qualified(change)} 已存在`);
                    break;
                }
                const names = new Set<string>();
                const dup = change.fields.find((f) => {
                    const key = f.name.toLowerCase();
                    if (names.has(key)) return true;
                    names.add(key);
                    return false;
                });
                if (dup) {
                    fail(`字段 ${dup.name} 重复`);
                    break;
                }
                let created: DBTable = {
                    id: generateId(),
                    name: change.table,
                    schema: change.schema ?? defaultSchemas[databaseType],
                    ...nextTablePosition(input, placed++),
                    fields: change.fields.map((f) =>
                        buildField(f, databaseType)
                    ),
                    indexes: [],
                    color: defaultTableColor,
                    isView: false,
                    createdAt: Date.now(),
                    order: tables.length,
                    ...(change.comment ? { comments: change.comment } : {}),
                    ...(change.group ? { group: change.group } : {}),
                };
                const indexes: DBIndex[] = [];
                let indexError: string | undefined;
                for (const spec of change.indexes ?? []) {
                    const index = buildIndex(created, spec);
                    if (typeof index === 'string') {
                        indexError = index;
                        break;
                    }
                    indexes.push(index);
                }
                if (indexError) {
                    fail(indexError);
                    break;
                }
                created = withPrimaryKeyIndex({ ...created, indexes });
                tables = [...tables, created];
                touched.add(created.id);
                break;
            }
            case 'drop_table':
                tables = tables.filter((t) => t.id !== table!.id);
                touched.delete(table!.id);
                break;
            case 'update_table': {
                if (
                    change.newName &&
                    !sameName(change.newName, table!.name) &&
                    findTable(
                        tables,
                        change.newName,
                        table!.schema ?? undefined
                    )
                ) {
                    fail(`表 ${change.newName} 已存在`);
                    break;
                }
                replace({
                    ...table!,
                    ...(change.newName ? { name: change.newName } : {}),
                    ...(change.comment !== undefined
                        ? { comments: change.comment || null }
                        : {}),
                    ...(change.group !== undefined
                        ? { group: change.group || null }
                        : {}),
                });
                break;
            }
            case 'add_field': {
                if (
                    table!.fields.some((f) =>
                        sameName(f.name, change.field.name)
                    )
                ) {
                    fail(`字段 ${table!.name}.${change.field.name} 已存在`);
                    break;
                }
                const field = buildField(change.field, databaseType);
                const fields = [...table!.fields];
                const afterIndex = change.after
                    ? fields.findIndex((f) => sameName(f.name, change.after))
                    : -1;
                if (afterIndex >= 0) fields.splice(afterIndex + 1, 0, field);
                else fields.push(field);
                replace(withPrimaryKeyIndex({ ...table!, fields }));
                break;
            }
            case 'update_field': {
                const field = table!.fields.find((f) =>
                    sameName(f.name, change.field)
                );
                if (!field) {
                    fail(`字段 ${table!.name}.${change.field} 不存在`);
                    break;
                }
                const c = change.changes;
                if (
                    c.newName &&
                    !sameName(c.newName, field.name) &&
                    table!.fields.some((f) => sameName(f.name, c.newName))
                ) {
                    fail(`字段 ${table!.name}.${c.newName} 已存在`);
                    break;
                }
                const typeAttrs = c.type
                    ? {
                          characterMaximumLength: null,
                          precision: null,
                          scale: null,
                          ...fieldTypeFromString(c.type, databaseType),
                      }
                    : {};
                const updated: DBField = {
                    ...field,
                    ...typeAttrs,
                    ...(c.newName ? { name: c.newName } : {}),
                    ...(c.nullable !== undefined
                        ? { nullable: c.nullable }
                        : {}),
                    ...(c.primaryKey !== undefined
                        ? { primaryKey: c.primaryKey }
                        : {}),
                    ...(c.unique !== undefined ? { unique: c.unique } : {}),
                    ...(c.autoIncrement !== undefined
                        ? { increment: c.autoIncrement }
                        : {}),
                    ...(c.default !== undefined ? { default: c.default } : {}),
                    ...(c.comment !== undefined
                        ? { comments: c.comment || null }
                        : {}),
                };
                if (updated.primaryKey) updated.nullable = false;
                replace(
                    withPrimaryKeyIndex({
                        ...table!,
                        fields: table!.fields.map((f) =>
                            f.id === field.id ? updated : f
                        ),
                    })
                );
                break;
            }
            case 'drop_field': {
                const field = table!.fields.find((f) =>
                    sameName(f.name, change.field)
                );
                if (!field) {
                    fail(`字段 ${table!.name}.${change.field} 不存在`);
                    break;
                }
                if (table!.fields.length === 1) {
                    fail(`不能删除 ${table!.name} 的最后一个字段`);
                    break;
                }
                replace(
                    withPrimaryKeyIndex({
                        ...table!,
                        fields: table!.fields.filter((f) => f.id !== field.id),
                        indexes: table!.indexes
                            .map((idx) => ({
                                ...idx,
                                fieldIds: idx.fieldIds.filter(
                                    (id) => id !== field.id
                                ),
                            }))
                            .filter((idx) => idx.fieldIds.length > 0),
                    })
                );
                break;
            }
            case 'add_index': {
                const index = buildIndex(table!, change.index);
                if (typeof index === 'string') {
                    fail(index);
                    break;
                }
                if (table!.indexes.some((i) => sameName(i.name, index.name))) {
                    fail(`索引 ${index.name} 已存在`);
                    break;
                }
                replace({ ...table!, indexes: [...table!.indexes, index] });
                break;
            }
            case 'drop_index': {
                const index = table!.indexes.find((i) =>
                    sameName(i.name, change.name)
                );
                if (!index) {
                    fail(`索引 ${table!.name}.${change.name} 不存在`);
                    break;
                }
                replace({
                    ...table!,
                    indexes: table!.indexes.filter((i) => i.id !== index.id),
                });
                break;
            }
            case 'add_relationship': {
                const field = table!.fields.find((f) =>
                    sameName(f.name, change.field)
                );
                if (!field) {
                    fail(`字段 ${table!.name}.${change.field} 不存在`);
                    break;
                }
                const ref = findTable(tables, change.toTable, change.toSchema);
                if (!ref) {
                    fail(`被引用的表 ${change.toTable} 不存在`);
                    break;
                }
                const pk = ref.fields.filter((f) => f.primaryKey);
                const refField = change.toField
                    ? ref.fields.find((f) => sameName(f.name, change.toField))
                    : pk.length === 1
                      ? pk[0]
                      : undefined;
                if (!refField) {
                    fail(
                        change.toField
                            ? `字段 ${ref.name}.${change.toField} 不存在`
                            : `表 ${ref.name} 没有单列主键，请写明 toField`
                    );
                    break;
                }
                if (
                    relationships.some(
                        (r) =>
                            r.targetFieldId === field.id &&
                            r.sourceFieldId === refField.id
                    )
                ) {
                    fail(
                        `关系 ${table!.name}.${field.name} → ${ref.name}.${refField.name} 已存在`
                    );
                    break;
                }
                relationships = [
                    ...relationships,
                    {
                        id: generateId(),
                        name:
                            change.name ||
                            `fk_${table!.name}_${field.name}_${ref.name}`,
                        sourceSchema: ref.schema,
                        sourceTableId: ref.id,
                        sourceFieldId: refField.id,
                        targetSchema: table!.schema,
                        targetTableId: table!.id,
                        targetFieldId: field.id,
                        sourceCardinality: 'one',
                        targetCardinality:
                            (change.oneToOne ??
                            (field.unique || field.primaryKey))
                                ? 'one'
                                : 'many',
                        createdAt: Date.now(),
                    },
                ];
                touched.add(table!.id);
                break;
            }
            case 'drop_relationship': {
                const field = change.field
                    ? table!.fields.find((f) => sameName(f.name, change.field))
                    : undefined;
                if (change.field && !field) {
                    fail(`字段 ${table!.name}.${change.field} 不存在`);
                    break;
                }
                const toTable = change.toTable
                    ? findTable(tables, change.toTable)
                    : undefined;
                const onTable = (r: DBRelationship) =>
                    r.sourceTableId === table!.id ||
                    r.targetTableId === table!.id;
                const matches = relationships.filter((r) => {
                    if (!onTable(r)) return false;
                    if (change.name) return sameName(r.name, change.name);
                    if (
                        r.targetFieldId !== field!.id &&
                        r.sourceFieldId !== field!.id
                    ) {
                        return false;
                    }
                    return (
                        !toTable ||
                        r.sourceTableId === toTable.id ||
                        r.targetTableId === toTable.id
                    );
                });
                if (matches.length === 0) {
                    fail(
                        `没有找到要删除的关系（${describeChange(change).label}）`
                    );
                    break;
                }
                const ids = new Set(matches.map((r) => r.id));
                relationships = relationships.filter((r) => !ids.has(r.id));
                touched.add(table!.id);
                break;
            }
        }
    }

    // Dropped tables and fields take their relationships with them.
    const fieldIds = new Map(
        tables.map((t) => [t.id, new Set(t.fields.map((f) => f.id))])
    );
    relationships = relationships.filter(
        (r) =>
            fieldIds.get(r.sourceTableId)?.has(r.sourceFieldId) &&
            fieldIds.get(r.targetTableId)?.has(r.targetFieldId)
    );

    return {
        tables,
        relationships,
        issues,
        touchedTableIds: [...touched].filter((id) =>
            tables.some((t) => t.id === id)
        ),
    };
};
