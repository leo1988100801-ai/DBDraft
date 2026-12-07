import { generateId } from '@/lib/utils';
import type { DBTable } from '@/lib/domain/db-table';
import type { DatabaseType } from '@/lib/domain/database-type';
import {
    MAX_AI_ARCHIVE_ITEMS,
    MAX_AI_ARCHIVE_SUMMARY,
    MAX_AI_ARCHIVES,
    MAX_AI_MEMORIES,
    MAX_AI_MEMORY_LENGTH,
    type ProjectAiArchive,
    type ProjectAiMemory,
    type ProjectAiSettings,
} from '@/lib/desktop/project/project-file';
import {
    getProjectAi,
    getProjectState,
    updateProjectAi,
} from '@/lib/desktop/project/project-store';
import type { AppliedTableSnapshot, ChatState } from './ai-chat-store';
import { fieldTypeToString } from './proposal';
import { findSimilarMemory, maskSecrets } from './project-memory';
import { aiBridge } from './ai-settings-store';
import { agentInfo } from './ai-bridge';

/** Long-term memory above this size is merged or demoted on consolidation. */
export const MEMORY_BUDGET_CHARS = 3000;
const MAX_TRANSCRIPT = 40000;
const MAX_LINE = 1500;

export type MemoryChange =
    | { op: 'add'; memory: ProjectAiMemory }
    | { op: 'update'; id: string; before: string; after: string }
    | { op: 'remove' | 'demote'; memory: ProjectAiMemory; reason?: string };

export interface ConsolidationResult {
    archive: Omit<ProjectAiArchive, 'id' | 'createdAt'> | null;
    ops: (
        | { op: 'add'; text: string }
        | { op: 'update'; id: string; text: string }
        | { op: 'remove' | 'demote'; id: string; reason?: string }
    )[];
    used: string[];
}

const clip = (text: string, max = MAX_LINE) =>
    text.length > max ? `${text.slice(0, max)}…` : text;

export const snapshotTables = (
    tables: DBTable[],
    ids: string[],
    databaseType: DatabaseType
): AppliedTableSnapshot[] => {
    const wanted = new Set(ids);
    return tables
        .filter((t) => wanted.has(t.id))
        .map((t) => ({
            name: t.name,
            fields: t.fields.map((f) => ({
                name: f.name,
                type: fieldTypeToString(f, databaseType),
            })),
        }));
};

/** What the user changed by hand after applying a proposal. */
export const describeEditsAfterApply = (
    snapshots: AppliedTableSnapshot[],
    tables: DBTable[],
    databaseType: DatabaseType
): string[] =>
    snapshots.flatMap((snap) => {
        const table = tables.find((t) => t.name === snap.name);
        if (!table) return [`删除了表 ${snap.name}`];
        const now = new Map(
            table.fields.map((f) => [
                f.name,
                fieldTypeToString(f, databaseType),
            ])
        );
        const before = new Map(snap.fields.map((f) => [f.name, f.type]));
        const edits: string[] = [];
        for (const [name, type] of before) {
            const current = now.get(name);
            if (current === undefined)
                edits.push(`删除了 ${snap.name}.${name}`);
            else if (current !== type) {
                edits.push(`${snap.name}.${name} 类型 ${type} 改为 ${current}`);
            }
        }
        for (const [name, type] of now) {
            if (!before.has(name)) {
                edits.push(`给 ${snap.name} 新增了 ${name} ${type}`);
            }
        }
        return edits;
    });

const STATUS_LABEL = {
    pending: '未处理',
    applied: '已应用',
    discarded: '已放弃',
} as const;

export const hasNewUserContent = (chat: ChatState, from: number) =>
    chat.items.slice(from).some((item) => item.kind === 'user');

/** A plain-text digest of the conversation since `from`. */
export const buildTranscript = (
    chat: ChatState,
    from: number,
    tables: DBTable[],
    databaseType: DatabaseType
) => {
    const lines: string[] = [];
    for (const item of chat.items.slice(from)) {
        switch (item.kind) {
            case 'user': {
                const files = item.files?.length
                    ? `（附件：${item.files.map((f) => f.name).join('、')}）`
                    : '';
                lines.push(`用户：${clip(item.text)}${files}`);
                break;
            }
            case 'assistant':
                if (item.text.trim()) lines.push(`助手：${clip(item.text)}`);
                break;
            case 'proposal': {
                const p = chat.proposals[item.proposalId];
                if (!p) break;
                lines.push(
                    `提案 #${p.number}（${STATUS_LABEL[p.status]}）：${p.summary}`,
                    ...p.items
                        .slice(0, 20)
                        .map((i) => `  - ${i.label}：${clip(i.detail, 300)}`)
                );
                if (p.status === 'applied' && p.appliedTables?.length) {
                    const edits = describeEditsAfterApply(
                        p.appliedTables,
                        tables,
                        databaseType
                    );
                    if (edits.length) {
                        lines.push(
                            `  用户应用后又手动修改：${edits.slice(0, 20).join('；')}`
                        );
                    }
                }
                break;
            }
            case 'skill-install':
                lines.push(
                    `从 Skill 市场安装 ${item.name}：${item.status === 'installed' ? '已安装' : '未安装'}`
                );
                break;
            case 'plugin-install':
                lines.push(
                    `从插件市场安装 ${item.name}：${item.status === 'installed' ? '已安装' : '未安装'}`
                );
                break;
            case 'delegation':
                lines.push(
                    `委派 ${agentInfo(item.agent).label}：${item.summary}（${item.status === 'done' ? `结论：${clip(item.result ?? '')}` : '未完成'}）`
                );
                break;
            case 'memory':
                lines.push(
                    `助手记入长期记忆：${item.text}${item.withdrawn ? '（用户已撤回）' : ''}`
                );
                break;
            default:
                break;
        }
    }
    const text = lines.join('\n');
    return text.length > MAX_TRANSCRIPT
        ? `（前面省略）\n${text.slice(-MAX_TRANSCRIPT)}`
        : text;
};

const SOURCE_LABEL = { user: '用户', ai: '助手', auto: '自动整理' } as const;

export const CONSOLIDATION_SYSTEM_PROMPT = [
    '你负责整理 DBDraft 数据库设计助手的项目记忆。根据一段刚结束的对话输出 JSON，不要输出其它内容。',
    '记忆分两层：',
    '- 长期记忆：稳定、可复用的项目约定和偏好（命名、前缀、类型、必备字段、索引习惯、用户反复表达的偏好），每次新对话都会发给助手，要精炼。',
    '- 历史摘要：这段对话做了什么、做了哪些决定和原因、放弃了哪些方案和原因，以后按需检索。',
    '规则：',
    '1. 只记录用户明确表达的，或通过采纳、放弃提案、应用后手动修改体现出来的内容；助手自己的建议不算约定。',
    '2. 一次性的具体任务（例如给某张表加索引）不进长期记忆，写进历史摘要。',
    '3. 与已有长期记忆重复时不要新增；表述可以更准确时用 update；用户明确改变了主意时用 update 覆盖旧的。对话里“助手记入长期记忆”的内容已经在已有长期记忆里，不要再加。',
    '4. 已有长期记忆里如果有只针对某张表的一次性设计（不是全项目通用的约定），demote 到历史摘要。',
    '5. 来源为“用户”的已有记忆不要 remove 或 demote。',
    '6. 长期记忆超出预算时，合并相近条目（update 其中一条，remove 其余），或把很久没用到的 demote 到历史摘要。',
    '7. 绝不记录密码、密钥、连接串等凭据。',
    '8. 每条长期记忆不超过 120 字，使用简体中文。',
    '9. 没有值得长期记住的内容时 memories 为空数组；对话没有实质内容时 archive 为 null。',
    '输出格式：',
    '{"archive": {"title": "不超过 20 字", "summary": "不超过 300 字", "decisions": ["决定及原因"], "tables": ["涉及的表名"]} 或 null,',
    ' "memories": [{"op": "add", "text": "…"}, {"op": "update", "id": "已有记忆的 id", "text": "…"}, {"op": "remove", "id": "…", "reason": "…"}, {"op": "demote", "id": "…"}],',
    ' "used": ["这段对话里实际用到的已有记忆 id"]}',
].join('\n');

export const buildConsolidationInput = (
    ai: ProjectAiSettings | undefined,
    transcript: string,
    databaseType: string
) => {
    const memories = ai?.memories ?? [];
    const size = memories.reduce((n, m) => n + m.text.length, 0);
    const memoryLines = memories.map((m) => {
        const usage = m.useCount
            ? `，用到 ${m.useCount} 次，最近 ${m.lastUsedAt?.slice(0, 10)}`
            : '，还没被用到';
        return `- [${m.id}]（来源：${SOURCE_LABEL[m.source]}，记于 ${m.createdAt.slice(0, 10)}${usage}）${m.text}`;
    });
    return [
        `数据库类型：${databaseType}`,
        ai?.rules?.trim()
            ? `项目规范（用户手写，仅供参考）：\n${ai.rules}`
            : '',
        `已有长期记忆（${memories.length} 条，约 ${size} 字，预算 ${MEMORY_BUDGET_CHARS} 字${size > MEMORY_BUDGET_CHARS ? '，已超出预算' : ''}）：`,
        memoryLines.length ? memoryLines.join('\n') : '（无）',
        '',
        '对话记录：',
        transcript,
    ]
        .filter((line) => line !== '')
        .join('\n');
};

const str = (value: unknown, max: number) =>
    typeof value === 'string' ? value.trim().slice(0, max) : '';

export const parseConsolidation = (raw: string): ConsolidationResult => {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('整理结果不是 JSON');
    const data = JSON.parse(raw.slice(start, end + 1)) as Record<
        string,
        unknown
    >;
    const a = data.archive as Record<string, unknown> | null | undefined;
    const list = (value: unknown, max: number, length: number) =>
        Array.isArray(value)
            ? value
                  .map((v) => str(v, length))
                  .filter(Boolean)
                  .slice(0, max)
            : [];
    const archive =
        a && typeof a === 'object' && str(a.summary, MAX_AI_ARCHIVE_SUMMARY)
            ? {
                  title: str(a.title, 40) || '对话摘要',
                  summary: str(a.summary, MAX_AI_ARCHIVE_SUMMARY),
                  decisions: list(a.decisions, MAX_AI_ARCHIVE_ITEMS, 300),
                  tables: list(a.tables, 40, 120),
              }
            : null;
    const ops: ConsolidationResult['ops'] = [];
    for (const op of Array.isArray(data.memories) ? data.memories : []) {
        if (!op || typeof op !== 'object') continue;
        const o = op as Record<string, unknown>;
        const text = str(o.text, MAX_AI_MEMORY_LENGTH);
        const id = str(o.id, 100);
        if (o.op === 'add' && text) ops.push({ op: 'add', text });
        else if (o.op === 'update' && id && text) {
            ops.push({ op: 'update', id, text });
        } else if ((o.op === 'remove' || o.op === 'demote') && id) {
            ops.push({ op: o.op, id, reason: str(o.reason, 200) || undefined });
        }
    }
    return { archive, ops, used: list(data.used, 100, 100) };
};

/** Applies a consolidation to the AI settings without touching the store. */
export const applyConsolidationTo = (
    ai: ProjectAiSettings,
    result: ConsolidationResult,
    now = new Date().toISOString()
): {
    ai: ProjectAiSettings;
    changes: MemoryChange[];
    archive?: ProjectAiArchive;
} => {
    let memories = [...(ai.memories ?? [])];
    const changes: MemoryChange[] = [];
    const demoted: string[] = [];
    for (const op of result.ops) {
        if (op.op === 'add') {
            const text = maskSecrets(op.text).text;
            if (memories.length >= MAX_AI_MEMORIES) continue;
            if (findSimilarMemory(memories, text)) continue;
            const memory: ProjectAiMemory = {
                id: generateId(),
                text,
                source: 'auto',
                createdAt: now,
            };
            memories.push(memory);
            changes.push({ op: 'add', memory });
            continue;
        }
        const target = memories.find((m) => m.id === op.id);
        if (!target) continue;
        if (op.op === 'update') {
            const text = maskSecrets(op.text).text;
            if (text === target.text) continue;
            memories = memories.map((m) =>
                m.id === op.id ? { ...m, text, updatedAt: now } : m
            );
            changes.push({
                op: 'update',
                id: op.id,
                before: target.text,
                after: text,
            });
            continue;
        }
        if (target.source === 'user') continue;
        memories = memories.filter((m) => m.id !== op.id);
        changes.push({ op: op.op, memory: target, reason: op.reason });
        if (op.op === 'demote') demoted.push(target.text);
    }

    const used = new Set(result.used);
    memories = memories.map((m) =>
        used.has(m.id)
            ? { ...m, lastUsedAt: now, useCount: (m.useCount ?? 0) + 1 }
            : m
    );

    let archive: ProjectAiArchive | undefined;
    if (result.archive || demoted.length) {
        const base = result.archive ?? {
            title: '长期记忆降级',
            summary: '这些约定很久没用到，从长期记忆移到这里，需要时可以检索。',
            decisions: [],
            tables: [],
        };
        archive = {
            id: generateId(),
            title: maskSecrets(base.title).text,
            summary: maskSecrets(base.summary).text,
            decisions: [
                ...base.decisions,
                ...demoted.map((d) => `（原长期记忆）${d}`),
            ]
                .slice(0, MAX_AI_ARCHIVE_ITEMS + demoted.length)
                .map((d) => maskSecrets(d).text),
            tables: base.tables,
            createdAt: now,
        };
    }
    const archives = archive
        ? [...(ai.archives ?? []), archive].slice(-MAX_AI_ARCHIVES)
        : ai.archives;
    return {
        ai: {
            ...ai,
            memories: memories.length ? memories : undefined,
            archives: archives?.length ? archives : undefined,
        },
        changes,
        archive,
    };
};

export const undoMemoryChange = (change: MemoryChange) => {
    const ai = getProjectAi();
    if (!ai) return;
    const memories = ai.memories ?? [];
    switch (change.op) {
        case 'add':
            updateProjectAi({
                memories: memories.filter((m) => m.id !== change.memory.id),
            });
            return;
        case 'update':
            updateProjectAi({
                memories: memories.map((m) =>
                    m.id === change.id ? { ...m, text: change.before } : m
                ),
            });
            return;
        default:
            if (memories.some((m) => m.id === change.memory.id)) return;
            updateProjectAi({ memories: [...memories, change.memory] });
    }
};

const running = new Set<string>();

/**
 * Digests the conversation since `from` into cold memory and long-term
 * memory updates. Resolves to null when there was nothing to do.
 */
export const consolidateConversation = async ({
    projectId,
    chat,
    from,
    tables,
    databaseType,
    modelId,
}: {
    projectId: string;
    chat: ChatState;
    from: number;
    tables: DBTable[];
    databaseType: DatabaseType;
    modelId?: string | null;
}) => {
    const ai = getProjectAi();
    if (!aiBridge || !ai?.enabled || ai.autoMemory === false) return null;
    if (!hasNewUserContent(chat, from) || running.has(projectId)) return null;
    running.add(projectId);
    try {
        const transcript = buildTranscript(chat, from, tables, databaseType);
        const response = await aiBridge.completeJson({
            modelId,
            system: CONSOLIDATION_SYSTEM_PROMPT,
            user: buildConsolidationInput(ai, transcript, databaseType),
        });
        if (!response.ok) throw new Error(response.error);
        const result = parseConsolidation(response.text);
        const current = getProjectAi();
        if (getProjectState()?.project.id !== projectId || !current) {
            return null;
        }
        const applied = applyConsolidationTo(current, result);
        updateProjectAi({
            memories: applied.ai.memories,
            archives: applied.ai.archives,
        });
        return applied;
    } finally {
        running.delete(projectId);
    }
};
