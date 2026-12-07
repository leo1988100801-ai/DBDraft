import type { Diagram } from '@/lib/domain/diagram';
import type { DBField } from '@/lib/domain/db-field';
import type { DBTable } from '@/lib/domain/db-table';

export interface DictField {
    name: string;
    type: string;
    nullable: boolean;
    primaryKey: boolean;
    unique: boolean;
    increment: boolean;
    default: string;
    comment: string;
}

export interface DictIndex {
    name: string;
    columns: string[];
    unique: boolean;
    primary: boolean;
}

export interface DictTable {
    id: string;
    label: string;
    comment: string;
    isView: boolean;
    fields: DictField[];
    indexes: DictIndex[];
    /** One line per relationship, written from this table's side */
    relations: string[];
}

export interface DictGroup {
    /** null for tables without a group */
    name: string | null;
    comment: string;
    tables: DictTable[];
}

export interface DictionaryOptions {
    /** Groups to include; undefined means all. null stands for ungrouped tables. */
    groups?: (string | null)[];
    includeViews?: boolean;
    groupComments?: Record<string, string>;
}

const tableLabel = (table: Pick<DBTable, 'name' | 'schema'>) =>
    table.schema ? `${table.schema}.${table.name}` : table.name;

export const fieldTypeLabel = (field: DBField) => {
    const name = field.type.name;
    if (/\(.*\)/.test(name)) return name;
    if (field.characterMaximumLength) {
        return `${name}(${field.characterMaximumLength})`;
    }
    if (field.precision) {
        return field.scale !== null && field.scale !== undefined
            ? `${name}(${field.precision},${field.scale})`
            : `${name}(${field.precision})`;
    }
    return `${name}${field.isArray ? '[]' : ''}`;
};

const CARDINALITY = { one: '一', many: '多' } as const;

export const buildDictionary = (
    diagram: Diagram,
    options: DictionaryOptions = {}
): DictGroup[] => {
    const tables = (diagram.tables ?? []).filter(
        (t) => options.includeViews !== false || !t.isView
    );
    const byId = new Map(tables.map((t) => [t.id, t]));
    const fieldName = (table: DBTable | undefined, id: string) =>
        table?.fields.find((f) => f.id === id)?.name ?? '?';

    const relationsOf = (table: DBTable) =>
        (diagram.relationships ?? []).flatMap((rel) => {
            const asSource = rel.sourceTableId === table.id;
            const asTarget = rel.targetTableId === table.id;
            if (!asSource && !asTarget) return [];
            const otherId = asSource ? rel.targetTableId : rel.sourceTableId;
            const other =
                byId.get(otherId) ??
                diagram.tables?.find((t) => t.id === otherId);
            const own = fieldName(
                table,
                asSource ? rel.sourceFieldId : rel.targetFieldId
            );
            const theirs = fieldName(
                other,
                asSource ? rel.targetFieldId : rel.sourceFieldId
            );
            const ownCard = asSource
                ? rel.sourceCardinality
                : rel.targetCardinality;
            const otherCard = asSource
                ? rel.targetCardinality
                : rel.sourceCardinality;
            return [
                `${own} → ${other ? tableLabel(other) : '?'}.${theirs}（${CARDINALITY[ownCard] ?? ownCard}对${CARDINALITY[otherCard] ?? otherCard}）`,
            ];
        });

    const toDict = (table: DBTable): DictTable => {
        const names = new Map(table.fields.map((f) => [f.id, f.name]));
        return {
            id: table.id,
            label: tableLabel(table),
            comment: table.comments?.trim() ?? '',
            isView: !!table.isView,
            fields: table.fields.map((f) => ({
                name: f.name,
                type: fieldTypeLabel(f),
                nullable: f.nullable,
                primaryKey: f.primaryKey,
                unique: f.unique,
                increment: !!f.increment,
                default: f.default ?? '',
                comment: f.comments?.trim() ?? '',
            })),
            indexes: table.indexes.map((index) => ({
                name: index.name,
                columns: index.fieldIds.map((id) => names.get(id) ?? '?'),
                unique: index.unique,
                primary: !!index.isPrimaryKey,
            })),
            relations: relationsOf(table),
        };
    };

    const groupNames: (string | null)[] = [];
    tables.forEach((t) => {
        const name = t.group || null;
        if (!groupNames.includes(name)) groupNames.push(name);
    });
    groupNames.sort((a, b) =>
        a === null ? 1 : b === null ? -1 : a.localeCompare(b, 'zh-Hans-CN')
    );

    return groupNames
        .filter((name) => !options.groups || options.groups.includes(name))
        .map((name) => ({
            name,
            comment: name ? (options.groupComments?.[name] ?? '') : '',
            tables: tables
                .filter((t) => (t.group || null) === name)
                .sort((a, b) => a.name.localeCompare(b.name))
                .map(toDict),
        }))
        .filter((group) => group.tables.length > 0);
};
