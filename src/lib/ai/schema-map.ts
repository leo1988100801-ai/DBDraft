import type { Diagram } from '@/lib/domain/diagram';
import type { DBField } from '@/lib/domain/db-field';
import type { DBTable } from '@/lib/domain/db-table';
import { fieldTypeToString } from './proposal';

/** 库表地图的结构部分：从关系图算出，不调用模型，也不保存。 */
export interface MapTableStructure {
    /** 表的全名，带模式时为 `schema.table`。 */
    key: string;
    kind: 'table' | 'view' | 'materialized_view';
    comment?: string;
    group?: string;
    fieldCount: number;
    primaryKey: string[];
    timeFields: string[];
    statusFields: { name: string; comment?: string }[];
    softDelete?: { field: string; hint: string };
    /** 这张表引用别的表的关系；`inferred` 表示关系图上没有、按字段名推断的。 */
    relations: { field: string; references: string; inferred?: true }[];
    /** 引用这张表的表。 */
    referencedBy: string[];
    /** 表名、注释、字段名、类型、字段注释的指纹，变了才需要重新生成语义部分。 */
    fingerprint: string;
}

const MAX_TIME_FIELDS = 6;
const MAX_STATUS_FIELDS = 8;
const MAX_COMMENT = 120;

export const tableKey = (t: Pick<DBTable, 'name' | 'schema'>) =>
    t.schema ? `${t.schema}.${t.name}` : t.name;

const kindOf = (t: DBTable): MapTableStructure['kind'] =>
    t.isMaterializedView ? 'materialized_view' : t.isView ? 'view' : 'table';

const clip = (text: string | null | undefined, max = MAX_COMMENT) => {
    const s = text?.replace(/\s+/g, ' ').trim();
    if (!s) return undefined;
    return s.length > max ? `${s.slice(0, max)}…` : s;
};

/** FNV-1a 的两路 32 位组合，只用来判断结构有没有变。 */
const hash = (text: string) => {
    let a = 0x811c9dc5;
    let b = 0x01000193;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        a = Math.imul(a ^ c, 0x01000193) >>> 0;
        b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
    }
    return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
};

export const tableFingerprint = (
    table: DBTable,
    typeOf: (f: DBField) => string
) =>
    hash(
        JSON.stringify([
            tableKey(table),
            table.comments?.trim() ?? '',
            table.fields.map((f) => [
                f.name,
                typeOf(f),
                f.comments?.trim() ?? '',
            ]),
        ])
    );

const TIME_NAME =
    /(^|_)(at|time|date|day|dt)$|^gmt_|^(create|update|modify)d?_?(time|date|at)?$/i;
const TIME_TYPE = /date|time/i;
const STATUS_NAME = /(^|_)(status|state|type|flag|kind|level|stage|category)$/i;
/** 注释里的取值说明，如“0可用，1禁用”“1-正常 2-冻结”“Y:是 N:否”。 */
const ENUM_ITEM =
    /(^|[\s,，;；、(（/])(?:[0-9]{1,3}\s*[:：=\-.、]?\s*|[A-Za-z]{1,3}\s*[:：=-]\s*)[\u4e00-\u9fffA-Za-z]{1,12}/g;
const SOFT_DELETE =
    /^(is_?deleted?|deleted|is_?del|del_?flag|delete_?flag|deleted_?flag|is_?delete|deleted_?at|delete_?time)$/i;

const hasEnumValues = (comment?: string | null) =>
    !!comment && (comment.match(ENUM_ITEM)?.length ?? 0) >= 2;

const softDeleteOf = (fields: DBField[]) => {
    const field = fields.find((f) => SOFT_DELETE.test(f.name));
    if (!field) return undefined;
    const comment = clip(field.comments);
    const byTime = /(_at|_time)$/i.test(field.name);
    return {
        field: field.name,
        hint:
            comment ??
            (byTime
                ? `${field.name} 为空表示未删除`
                : `按 ${field.name} 区分已删除的数据，具体取值以项目规范或注释为准`),
    };
};

type TypeFamily = 'number' | 'text' | 'other';

const familyOf = (type: string): TypeFamily => {
    const t = type.toLowerCase();
    if (/int|serial|numeric|decimal|number|float|double|real/.test(t))
        return 'number';
    if (/char|text|string|uuid|clob/.test(t)) return 'text';
    return 'other';
};

const compatible = (a: string, b: string) => {
    const x = familyOf(a);
    const y = familyOf(b);
    return x === 'other' || y === 'other' || x === y;
};

const TABLE_PREFIX = /^(t|tb|tbl|biz|sys|dim|fact|ods|dwd|dws|ads)_/i;

const bareName = (name: string) => name.toLowerCase().replace(TABLE_PREFIX, '');

/** 只有一个主键字段时返回它，多字段主键不参与推断。 */
const singlePk = (t: DBTable) => {
    const pks = t.fields.filter((f) => f.primaryKey);
    return pks.length === 1 ? pks[0] : undefined;
};

/**
 * 按字段名推断关系图上没有画出的关系：
 * - 字段名和别的表的单一主键同名（如 `order_id` 对应主键也叫 `order_id` 的表）；
 * - `xxx_id` 对应表名为 `xxx`（去掉常见前缀、加复数 s 后比较）且主键为 `id` 的表；
 * - `parent_id`、`pid` 对应本表主键。
 * 两边的类型大类（数字、文本）不一致时不推断。
 */
const inferRelations = (
    tables: DBTable[],
    typeOf: (f: DBField) => string,
    linked: Set<string>
) => {
    const byPkName = new Map<string, DBTable[]>();
    const byBareName = new Map<string, DBTable[]>();
    for (const t of tables) {
        if (t.isView) continue;
        const pk = singlePk(t);
        if (!pk) continue;
        const pkName = pk.name.toLowerCase();
        if (pkName !== 'id')
            byPkName.set(pkName, [...(byPkName.get(pkName) ?? []), t]);
        const bare = bareName(t.name);
        byBareName.set(bare, [...(byBareName.get(bare) ?? []), t]);
    }
    const result = new Map<string, MapTableStructure['relations']>();
    for (const t of tables) {
        const own: MapTableStructure['relations'] = [];
        for (const f of t.fields) {
            if (f.primaryKey && singlePk(t) === f) continue;
            const name = f.name.toLowerCase();
            if (linked.has(`${t.id}:${f.id}`)) continue;
            let target: DBTable | undefined;
            if (name === 'parent_id' || name === 'pid') {
                target = singlePk(t) ? t : undefined;
            } else {
                const samePk = (byPkName.get(name) ?? []).filter(
                    (o) => o !== t
                );
                if (samePk.length === 1) target = samePk[0];
                const stem = /^(.+)_id$/.exec(name)?.[1];
                if (!target && stem) {
                    const candidates = [stem, `${stem}s`, `${stem}es`].flatMap(
                        (s) => byBareName.get(s) ?? []
                    );
                    const withId = candidates.filter(
                        (o) =>
                            o !== t && singlePk(o)?.name.toLowerCase() === 'id'
                    );
                    if (withId.length === 1) target = withId[0];
                }
            }
            const pk = target && singlePk(target);
            if (!target || !pk || !compatible(typeOf(f), typeOf(pk))) continue;
            own.push({
                field: f.name,
                references: `${tableKey(target)}.${pk.name}`,
                inferred: true,
            });
        }
        if (own.length) result.set(t.id, own);
    }
    return result;
};

const structureCache = new WeakMap<
    DBTable[],
    {
        relationships: Diagram['relationships'];
        databaseType: Diagram['databaseType'];
        result: MapTableStructure[];
    }
>();

/**
 * 算出整张关系图的结构部分，顺序与关系图里的表一致。
 * 表和关系没变时直接复用上次的结果，调用方不能修改返回值。
 */
export const buildStructureMap = (diagram: Diagram): MapTableStructure[] => {
    const tables = diagram.tables;
    if (!tables) return computeStructureMap(diagram);
    const cached = structureCache.get(tables);
    if (
        cached &&
        cached.relationships === diagram.relationships &&
        cached.databaseType === diagram.databaseType
    ) {
        return cached.result;
    }
    const result = computeStructureMap(diagram);
    structureCache.set(tables, {
        relationships: diagram.relationships,
        databaseType: diagram.databaseType,
        result,
    });
    return result;
};

const computeStructureMap = (diagram: Diagram): MapTableStructure[] => {
    const tables = diagram.tables ?? [];
    const typeOf = (f: DBField) => fieldTypeToString(f, diagram.databaseType);
    const byId = new Map(tables.map((t) => [t.id, t]));
    const fieldName = (tableId: string, fieldId: string) =>
        byId.get(tableId)?.fields.find((f) => f.id === fieldId)?.name;
    const drawn = new Map<string, MapTableStructure['relations']>();
    const referencedBy = new Map<string, Set<string>>();
    const linked = new Set<string>();
    for (const r of diagram.relationships ?? []) {
        // 关系的 target 是外键所在的表，source 是被引用的表。
        const from = byId.get(r.targetTableId);
        const to = byId.get(r.sourceTableId);
        const field = fieldName(r.targetTableId, r.targetFieldId);
        const toField = fieldName(r.sourceTableId, r.sourceFieldId);
        if (!from || !to || !field || !toField) continue;
        linked.add(`${from.id}:${r.targetFieldId}`);
        drawn.set(from.id, [
            ...(drawn.get(from.id) ?? []),
            { field, references: `${tableKey(to)}.${toField}` },
        ]);
    }
    const inferred = inferRelations(tables, typeOf, linked);
    for (const [tableId, list] of [...drawn, ...inferred]) {
        const from = byId.get(tableId);
        if (!from) continue;
        for (const rel of list) {
            const target = rel.references.slice(
                0,
                rel.references.lastIndexOf('.')
            );
            if (target === tableKey(from)) continue;
            const set = referencedBy.get(target) ?? new Set<string>();
            set.add(tableKey(from));
            referencedBy.set(target, set);
        }
    }
    return tables.map((t) => {
        const key = tableKey(t);
        const status = t.fields.filter(
            (f) =>
                !f.primaryKey &&
                !SOFT_DELETE.test(f.name) &&
                (STATUS_NAME.test(f.name) || hasEnumValues(f.comments))
        );
        return {
            key,
            kind: kindOf(t),
            comment: clip(t.comments),
            group: t.group ?? undefined,
            fieldCount: t.fields.length,
            primaryKey: t.fields.filter((f) => f.primaryKey).map((f) => f.name),
            timeFields: t.fields
                .filter(
                    (f) =>
                        !SOFT_DELETE.test(f.name) &&
                        (TIME_TYPE.test(typeOf(f)) || TIME_NAME.test(f.name))
                )
                .slice(0, MAX_TIME_FIELDS)
                .map((f) => f.name),
            statusFields: status.slice(0, MAX_STATUS_FIELDS).map((f) => ({
                name: f.name,
                comment: clip(f.comments),
            })),
            softDelete: softDeleteOf(t.fields),
            relations: [
                ...(drawn.get(t.id) ?? []),
                ...(inferred.get(t.id) ?? []),
            ],
            referencedBy: [...(referencedBy.get(key) ?? [])],
            fingerprint: tableFingerprint(t, typeOf),
        };
    });
};
