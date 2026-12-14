import type { Diagram } from '@/lib/domain/diagram';
import type { DBTable } from '@/lib/domain/db-table';
import {
    applyProposalItems,
    buildProposalItems,
    fieldTypeToString,
    findTable,
    parseChanges,
    type AiProposalItem,
} from './proposal';

export interface AiToolResult {
    text: string;
    isError?: boolean;
}

export interface AiToolContext {
    diagram: Diagram;
    /** Registers a validated proposal in the chat; returns its number. */
    addProposal: (summary: string, items: AiProposalItem[]) => number;
    /** Stores a project convention in the .dbm. */
    addMemory?: (
        text: string
    ) => { ok: true; masked: boolean } | { ok: false; error: string };
    /** Searches long-term memory and conversation digests. */
    searchMemory?: (query: string) => { kind: string; text: string }[];
    /** 按业务说法在库表地图里找表。 */
    searchSchema?: (input: Record<string, unknown>) => AiToolResult;
}

const MAX_OVERVIEW_TABLES = 500;
const MAX_DETAIL_TABLES = 30;

const tableKind = (t: DBTable) =>
    t.isMaterializedView ? 'materialized_view' : t.isView ? 'view' : 'table';

const tableLabel = (t: DBTable) =>
    t.schema ? `${t.schema}.${t.name}` : t.name;

const json = (value: unknown): AiToolResult => ({
    text: JSON.stringify(value),
});

const overview = (diagram: Diagram, args: Record<string, unknown>) => {
    const group = typeof args.group === 'string' ? args.group.trim() : '';
    const all = diagram.tables ?? [];
    const tables = group ? all.filter((t) => (t.group ?? '') === group) : all;
    const groups = [
        ...new Set(all.map((t) => t.group).filter((g): g is string => !!g)),
    ];
    return json({
        databaseType: diagram.databaseType,
        diagramName: diagram.name,
        tableCount: all.length,
        groups,
        ...(group ? { group } : {}),
        tables: tables.slice(0, MAX_OVERVIEW_TABLES).map((t) => ({
            name: tableLabel(t),
            kind: tableKind(t),
            comment: t.comments ?? undefined,
            group: t.group ?? undefined,
            fieldCount: t.fields.length,
        })),
        truncated: tables.length > MAX_OVERVIEW_TABLES || undefined,
        relationshipCount: diagram.relationships?.length ?? 0,
    });
};

const details = (diagram: Diagram, args: Record<string, unknown>) => {
    const names = Array.isArray(args.tables)
        ? args.tables.filter((n): n is string => typeof n === 'string')
        : [];
    if (names.length === 0) {
        return { text: 'tables 必须是非空的表名数组', isError: true };
    }
    return json(tableDetails(diagram, names.slice(0, MAX_DETAIL_TABLES)).value);
};

/** Full structure of the named tables (all tables when none are named). */
export const tableDetails = (diagram: Diagram, names?: string[]) => {
    const all = diagram.tables ?? [];
    const missing: string[] = [];
    const found = names?.length
        ? names.flatMap((name) => {
              const table = findTable(all, name);
              if (!table) missing.push(name);
              return table ? [table] : [];
          })
        : all;
    const ids = new Set(found.map((t) => t.id));
    const byId = new Map(all.map((t) => [t.id, t]));
    const fieldName = (tableId: string, fieldId: string) =>
        byId.get(tableId)?.fields.find((f) => f.id === fieldId)?.name;
    const value = {
        databaseType: diagram.databaseType,
        tables: found.map((t) => ({
            name: tableLabel(t),
            kind: tableKind(t),
            comment: t.comments ?? undefined,
            group: t.group ?? undefined,
            fields: t.fields.map((f) => ({
                name: f.name,
                type: fieldTypeToString(f, diagram.databaseType),
                nullable: f.nullable,
                primaryKey: f.primaryKey || undefined,
                unique: (f.unique && !f.primaryKey) || undefined,
                autoIncrement: f.increment || undefined,
                default: f.default ?? undefined,
                comment: f.comments ?? undefined,
            })),
            indexes: t.indexes
                .filter((i) => !i.isPrimaryKey)
                .map((i) => ({
                    name: i.name,
                    unique: i.unique,
                    columns: i.fieldIds
                        .map((id) => fieldName(t.id, id))
                        .filter(Boolean),
                })),
        })),
        relationships: (diagram.relationships ?? [])
            .filter((r) => ids.has(r.sourceTableId) || ids.has(r.targetTableId))
            .map((r) => ({
                name: r.name,
                field: `${byId.get(r.targetTableId)?.name}.${fieldName(r.targetTableId, r.targetFieldId)}`,
                references: `${byId.get(r.sourceTableId)?.name}.${fieldName(r.sourceTableId, r.sourceFieldId)}`,
                cardinality:
                    r.targetCardinality === 'one'
                        ? 'one_to_one'
                        : 'many_to_one',
            })),
        ...(missing.length ? { notFound: missing } : {}),
    };
    return { value, count: found.length, missing };
};

const propose = (
    { diagram, addProposal }: AiToolContext,
    args: Record<string, unknown>
): AiToolResult => {
    const summary =
        typeof args.summary === 'string' && args.summary.trim()
            ? args.summary.trim()
            : '结构变更';
    const { changes, errors } = parseChanges(args.changes);
    if (errors.length) {
        return {
            text: `提案格式有误，请修正后重新提交：\n${errors.join('\n')}`,
            isError: true,
        };
    }
    const items = buildProposalItems(changes);
    const { issues } = applyProposalItems({
        tables: diagram.tables ?? [],
        relationships: diagram.relationships ?? [],
        items,
        databaseType: diagram.databaseType,
    });
    if (issues.length) {
        const index = new Map(items.map((item, i) => [item.id, i + 1]));
        return {
            text: `提案校验失败，请修正后重新提交整批变更：\n${issues
                .map((i) => `第 ${index.get(i.itemId)} 项：${i.message}`)
                .join('\n')}`,
            isError: true,
        };
    }
    const number = addProposal(summary, items);
    return {
        text: `已生成提案 #${number}（${items.length} 项），等待用户在 DBDraft 中预览和应用。不要重复提交相同的提案。`,
    };
};

export const runAiTool = (
    name: string,
    args: unknown,
    context: AiToolContext
): AiToolResult => {
    const input =
        args && typeof args === 'object'
            ? (args as Record<string, unknown>)
            : {};
    switch (name) {
        case 'get_diagram_overview':
            return overview(context.diagram, input);
        case 'get_tables':
            return details(context.diagram, input);
        case 'propose_changes':
            return propose(context, input);
        case 'remember': {
            const text = typeof input.text === 'string' ? input.text : '';
            if (!context.addMemory) {
                return { text: '当前无法写入项目记忆', isError: true };
            }
            const result = context.addMemory(text);
            if (!result.ok) return { text: result.error, isError: true };
            return {
                text: `已记入项目记忆${result.masked ? '（疑似密钥的内容已打码）' : ''}。用户可以在对话里撤回，或在“项目记忆”里修改。`,
            };
        }
        case 'search_memory': {
            const query = typeof input.query === 'string' ? input.query : '';
            if (!query.trim()) {
                return { text: 'query 不能为空', isError: true };
            }
            const hits = context.searchMemory?.(query) ?? [];
            if (!hits.length) return { text: '没有找到相关的历史记忆' };
            return {
                text: hits
                    .map(
                        (h, i) =>
                            `${i + 1}. ${h.kind === 'archive' ? '【历史摘要】' : '【长期记忆】'}${h.text}`
                    )
                    .join('\n\n'),
            };
        }
        case 'search_schema':
            return (
                context.searchSchema?.(input) ?? {
                    text: '当前无法查找库表地图',
                    isError: true,
                }
            );
        default:
            return { text: `未知工具：${name}`, isError: true };
    }
};
