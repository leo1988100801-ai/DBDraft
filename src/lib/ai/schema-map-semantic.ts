import { useSyncExternalStore } from 'react';
import type { Diagram } from '@/lib/domain/diagram';
import type { DBTable } from '@/lib/domain/db-table';
import {
    MAX_MAP_DOMAIN,
    MAX_MAP_SUMMARY,
    MAX_MAP_TERM,
    MAX_MAP_TERMS,
    type ProjectSchemaMap,
    type ProjectSchemaMapEntry,
} from '@/lib/desktop/project/project-file';
import {
    getProjectAi,
    getProjectState,
    updateProjectAi,
} from '@/lib/desktop/project/project-store';
import { aiBridge } from './ai-settings-store';
import { fieldTypeToString } from './proposal';
import { maskSecrets } from './project-memory';
import {
    buildStructureMap,
    tableKey,
    type MapTableStructure,
} from './schema-map';

const MAX_BATCH_TABLES = 20;
const MAX_BATCH_CHARS = 12000;
const MAX_FIELDS_PER_TABLE = 60;
const MAX_FIELD_COMMENT = 60;

export interface SemanticResult {
    summary: string;
    domain: string;
    terms: string[];
}

/** 没有条目，或结构变了且不是手工改过的表。 */
export const staleTables = (
    structure: MapTableStructure[],
    entries: ProjectSchemaMapEntry[]
) => {
    const byTable = new Map(entries.map((e) => [e.table, e]));
    return structure.filter((t) => {
        const entry = byTable.get(t.key);
        return !entry || (!entry.manual && entry.fingerprint !== t.fingerprint);
    });
};

/** 去掉关系图里已经没有的表。 */
export const pruneEntries = (
    structure: MapTableStructure[],
    entries: ProjectSchemaMapEntry[]
) => {
    const keys = new Set(structure.map((t) => t.key));
    return entries.filter((e) => keys.has(e.table));
};

const KIND_LABEL = {
    table: '表',
    view: '视图',
    materialized_view: '物化视图',
} as const;

const clip = (text: string | null | undefined, max: number) => {
    const s = text?.replace(/\s+/g, ' ').trim() ?? '';
    return s.length > max ? `${s.slice(0, max)}…` : s;
};

/** 一张表发给模型的描述：只有结构，没有数据。 */
export const describeTableForMap = (
    table: DBTable,
    structure: MapTableStructure,
    databaseType: Diagram['databaseType']
) => {
    const fields = table.fields
        .slice(0, MAX_FIELDS_PER_TABLE)
        .map((f) =>
            [
                f.name,
                fieldTypeToString(f, databaseType),
                f.primaryKey ? '主键' : '',
                clip(f.comments, MAX_FIELD_COMMENT),
            ]
                .filter(Boolean)
                .join(' ')
        );
    const more =
        table.fields.length > MAX_FIELDS_PER_TABLE
            ? `；另有 ${table.fields.length - MAX_FIELDS_PER_TABLE} 个字段`
            : '';
    const relations = structure.relations.map(
        (r) => `${r.field} → ${r.references}${r.inferred ? '（推断）' : ''}`
    );
    return [
        `## ${structure.key}（${KIND_LABEL[structure.kind]}）${structure.comment ? `注释：${structure.comment}` : ''}`,
        structure.group ? `分组：${structure.group}` : '',
        `字段：${fields.join('；')}${more}`,
        relations.length ? `关系：${relations.join('；')}` : '',
        structure.referencedBy.length
            ? `被引用：${structure.referencedBy.slice(0, 10).join('、')}`
            : '',
    ]
        .filter(Boolean)
        .join('\n');
};

export const SEMANTIC_SYSTEM_PROMPT = [
    '你负责给 DBDraft 的“库表地图”整理每张表的业务含义，帮助数据库助手按用户的业务说法找到表。根据表结构输出 JSON，不要输出其它内容。',
    '规则：',
    '1. summary：一句话说明这张表存什么、一行代表什么，不超过 40 字；看不出业务含义时写“用途不明”，再写能看出的部分。',
    '2. domain：所属业务域，2 到 6 个字，如“会员”“订单”“权限”“日志”；优先沿用已有业务域，整个项目的业务域尽量不超过 15 个。',
    '3. terms：用户可能用来指这张表的业务说法和同义词，3 到 8 个，不要只重复表名，不要编造结构里看不出的含义。',
    '4. 只根据给出的表结构判断，使用简体中文。每张输入的表都要输出，table 与输入的表名完全一致。',
    '输出格式：{"tables": [{"table": "…", "summary": "…", "domain": "…", "terms": ["…"]}]}',
].join('\n');

/** 按条数和长度分批，每批一次模型调用。 */
export const batchTables = (descriptions: { key: string; text: string }[]) => {
    const batches: { key: string; text: string }[][] = [];
    let current: { key: string; text: string }[] = [];
    let size = 0;
    for (const d of descriptions) {
        if (
            current.length &&
            (current.length >= MAX_BATCH_TABLES ||
                size + d.text.length > MAX_BATCH_CHARS)
        ) {
            batches.push(current);
            current = [];
            size = 0;
        }
        current.push(d);
        size += d.text.length;
    }
    if (current.length) batches.push(current);
    return batches;
};

export const buildSemanticInput = (
    databaseType: string,
    batch: { text: string }[],
    domains: string[]
) =>
    [
        `数据库类型：${databaseType}`,
        `已有业务域：${domains.length ? domains.join('、') : '（无）'}`,
        '',
        ...batch.map((b) => b.text),
    ].join('\n');

const str = (value: unknown, max: number) =>
    typeof value === 'string'
        ? maskSecrets(value.replace(/\s+/g, ' ').trim()).text.slice(0, max)
        : '';

export const parseSemantic = (raw: string, wanted: Set<string>) => {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('模型返回的不是 JSON');
    const data = JSON.parse(raw.slice(start, end + 1)) as { tables?: unknown };
    const results = new Map<string, SemanticResult>();
    for (const item of Array.isArray(data.tables) ? data.tables : []) {
        if (!item || typeof item !== 'object') continue;
        const t = item as Record<string, unknown>;
        const table = typeof t.table === 'string' ? t.table.trim() : '';
        if (!wanted.has(table)) continue;
        const terms = Array.isArray(t.terms)
            ? [
                  ...new Set(
                      t.terms.map((x) => str(x, MAX_MAP_TERM)).filter(Boolean)
                  ),
              ]
            : [];
        results.set(table, {
            summary: str(t.summary, MAX_MAP_SUMMARY),
            domain: str(t.domain, MAX_MAP_DOMAIN),
            terms: terms.slice(0, MAX_MAP_TERMS),
        });
    }
    return results;
};

/** 写入生成结果；手工改过的条目不覆盖。 */
export const mergeSemantic = (
    entries: ProjectSchemaMapEntry[],
    results: Map<string, SemanticResult>,
    fingerprints: Map<string, string>,
    now = new Date().toISOString()
) => {
    const byTable = new Map(entries.map((e) => [e.table, e]));
    for (const [table, result] of results) {
        const fingerprint = fingerprints.get(table);
        if (!fingerprint || byTable.get(table)?.manual) continue;
        byTable.set(table, { table, fingerprint, ...result, updatedAt: now });
    }
    return [...byTable.values()].sort((a, b) => a.table.localeCompare(b.table));
};

export const mapDomains = (entries: ProjectSchemaMapEntry[]) => [
    ...new Set(entries.map((e) => e.domain).filter(Boolean)),
];

/** 后台生成时最多这么久写一次项目文件：大项目每次保存都要序列化整张关系图。 */
export const MAP_SAVE_INTERVAL_MS = 30000;

const saveEntries = (entries: ProjectSchemaMapEntry[], saveDelayMs = 0) => {
    const map = getProjectAi()?.schemaMap;
    updateProjectAi(
        { schemaMap: { ...(map ?? {}), entries } satisfies ProjectSchemaMap },
        saveDelayMs
    );
};

export interface SchemaMapStatus {
    running: boolean;
    done: number;
    total: number;
    error?: string;
    finishedAt?: string;
}

const statuses = new Map<string, SchemaMapStatus>();
const listeners = new Set<() => void>();
const IDLE: SchemaMapStatus = { running: false, done: 0, total: 0 };

const setStatus = (projectId: string, status: SchemaMapStatus) => {
    statuses.set(projectId, status);
    listeners.forEach((l) => l());
};

export const getSchemaMapStatus = (projectId: string) =>
    statuses.get(projectId) ?? IDLE;

export const useSchemaMapStatus = (projectId: string) =>
    useSyncExternalStore(
        (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        () => getSchemaMapStatus(projectId)
    );

/**
 * 按结构指纹增量生成语义部分：只处理没有条目或结构变了的表，每批写一次项目文件。
 * 没有可用的模型或项目没开 AI 时只清理已删除的表。
 */
export const updateSchemaMap = async ({
    projectId,
    diagram,
    modelId,
}: {
    projectId: string;
    diagram: Diagram;
    modelId?: string | null;
}) => {
    if (getSchemaMapStatus(projectId).running) return;
    const ai = getProjectAi();
    if (!ai?.enabled) return;
    const structure = buildStructureMap(diagram);
    const existing = ai.schemaMap?.entries ?? [];
    const pruned = pruneEntries(structure, existing);
    if (pruned.length !== existing.length) saveEntries(pruned);
    const stale = staleTables(structure, pruned);
    if (!stale.length || !aiBridge || !modelId) return;

    const tables = new Map((diagram.tables ?? []).map((t) => [tableKey(t), t]));
    const fingerprints = new Map(stale.map((t) => [t.key, t.fingerprint]));
    const batches = batchTables(
        stale.flatMap((s) => {
            const table = tables.get(s.key);
            return table
                ? [
                      {
                          key: s.key,
                          text: describeTableForMap(
                              table,
                              s,
                              diagram.databaseType
                          ),
                      },
                  ]
                : [];
        })
    );
    let done = 0;
    let nextSaveAt = 0;
    let pending: ProjectSchemaMapEntry[] | undefined;
    setStatus(projectId, { running: true, done, total: stale.length });
    try {
        for (const batch of batches) {
            const current = getProjectAi();
            if (
                getProjectState()?.project.id !== projectId ||
                !current?.enabled
            ) {
                break;
            }
            const response = await aiBridge.completeJson({
                modelId,
                system: SEMANTIC_SYSTEM_PROMPT,
                user: buildSemanticInput(
                    diagram.databaseType,
                    batch,
                    mapDomains(current.schemaMap?.entries ?? [])
                ),
            });
            if (!response.ok) throw new Error(response.error);
            const results = parseSemantic(
                response.text,
                new Set(batch.map((b) => b.key))
            );
            const latest = getProjectAi();
            if (getProjectState()?.project.id !== projectId || !latest) break;
            const merged = mergeSemantic(
                latest.schemaMap?.entries ?? [],
                results,
                fingerprints
            );
            const now = Date.now();
            if (now >= nextSaveAt) {
                nextSaveAt = now + MAP_SAVE_INTERVAL_MS;
                saveEntries(merged);
                pending = undefined;
            } else {
                saveEntries(merged, nextSaveAt - now);
                pending = merged;
            }
            done += batch.length;
            setStatus(projectId, { running: true, done, total: stale.length });
        }
        if (pending && getProjectState()?.project.id === projectId) {
            saveEntries(getProjectAi()?.schemaMap?.entries ?? pending);
        }
        setStatus(projectId, {
            running: false,
            done,
            total: stale.length,
            finishedAt: new Date().toISOString(),
        });
    } catch (error) {
        setStatus(projectId, {
            running: false,
            done,
            total: stale.length,
            error: error instanceof Error ? error.message : String(error),
            finishedAt: new Date().toISOString(),
        });
    }
};

/** 手工修改一张表的语义部分，之后不再被自动生成覆盖。 */
export const editMapEntry = (
    diagram: Diagram,
    table: string,
    patch: SemanticResult
) => {
    const structure = buildStructureMap(diagram).find((t) => t.key === table);
    if (!structure) return;
    const entries = getProjectAi()?.schemaMap?.entries ?? [];
    const entry: ProjectSchemaMapEntry = {
        table,
        fingerprint: structure.fingerprint,
        summary: str(patch.summary, MAX_MAP_SUMMARY),
        domain: str(patch.domain, MAX_MAP_DOMAIN),
        terms: [
            ...new Set(
                patch.terms.map((t) => str(t, MAX_MAP_TERM)).filter(Boolean)
            ),
        ].slice(0, MAX_MAP_TERMS),
        manual: true,
        updatedAt: new Date().toISOString(),
    };
    saveEntries(
        [...entries.filter((e) => e.table !== table), entry].sort((a, b) =>
            a.table.localeCompare(b.table)
        )
    );
};

/** 取消手工标记，下次更新时重新生成。 */
export const resetMapEntry = (table: string) => {
    const entries = getProjectAi()?.schemaMap?.entries ?? [];
    saveEntries(entries.filter((e) => e.table !== table));
};

export const setMapAuto = (auto: boolean) => {
    const map = getProjectAi()?.schemaMap;
    updateProjectAi({
        schemaMap: {
            entries: map?.entries ?? [],
            ...(auto ? {} : { auto: false }),
        },
    });
};
