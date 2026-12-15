import type { Diagram } from '@/lib/domain/diagram';
import type { DBTable } from '@/lib/domain/db-table';
import type { ProjectSchemaMapEntry } from '@/lib/desktop/project/project-file';
import { buildStructureMap, tableKey } from './schema-map';
import type { MapDbState } from './schema-map-db';
import type { AiToolResult } from './ai-tools';

const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 20;
const MAX_DOMAIN_LIST = 50;
const MAX_REASONS = 4;
export const MAX_DIRECTORY_DOMAINS = 30;

/** 查询拆成词：英文按分隔符，中文保留整词并拆成两字词。 */
export const schemaSearchTerms = (query: string) => {
    const words = query
        .toLowerCase()
        .split(/[\s,，。；;、:：!！?？()（）"'“”‘’`]+/)
        .filter(Boolean);
    const terms = new Set<string>();
    for (const word of words) {
        terms.add(word);
        if (/[\u4e00-\u9fff]/.test(word) && word.length > 2) {
            for (let i = 0; i < word.length - 1; i++) {
                terms.add(word.slice(i, i + 2));
            }
        }
    }
    return [...terms];
};

interface Hit {
    key: string;
    score: number;
    reasons: string[];
}

const scoreTable = (
    table: DBTable,
    key: string,
    entry: ProjectSchemaMapEntry | undefined,
    terms: string[]
): Hit => {
    let score = 0;
    const reasons = new Set<string>();
    const name = table.name.toLowerCase();
    const fullName = key.toLowerCase();
    const comment = table.comments?.toLowerCase() ?? '';
    const businessTerms = entry?.terms.map((t) => t.toLowerCase()) ?? [];
    for (const term of terms) {
        if (name === term || fullName === term) {
            score += 10;
            reasons.add(`表名是 ${term}`);
        } else if (fullName.includes(term)) {
            score += 5;
            reasons.add(`表名包含 ${term}`);
        }
        const businessTerm = businessTerms.find(
            (t) => t.includes(term) || (term.length > 1 && term.includes(t))
        );
        if (businessTerm) {
            score += 6;
            reasons.add(`业务词「${businessTerm}」`);
        }
        if (comment.includes(term)) {
            score += 4;
            reasons.add(`表注释包含「${term}」`);
        }
        if (entry?.summary.toLowerCase().includes(term)) {
            score += 3;
            reasons.add(`业务说明包含「${term}」`);
        }
        if (entry?.domain && entry.domain.toLowerCase().includes(term)) {
            score += 3;
            reasons.add(`业务域「${entry.domain}」`);
        }
        const fields = table.fields.filter(
            (f) =>
                f.name.toLowerCase().includes(term) ||
                !!f.comments?.toLowerCase().includes(term)
        );
        if (fields.length) {
            score += Math.min(fields.length, 2);
            reasons.add(
                `字段 ${fields
                    .slice(0, 2)
                    .map((f) => f.name)
                    .join('、')}`
            );
        }
    }
    return { key, score, reasons: [...reasons].slice(0, MAX_REASONS) };
};

/** 本地时间，精确到分钟。 */
export const localMinute = (iso?: string) => {
    const date = iso ? new Date(iso) : undefined;
    if (!date || Number.isNaN(date.getTime())) return '';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/** 用作查询依据的那次检查：第一个没有出错的连接。 */
const usableCheck = (state?: MapDbState) => state?.checks.find((c) => !c.error);

/**
 * 按业务说法找表：表名、注释、字段，加上库表地图的业务说明、业务域和业务词；
 * 结果带匹配原因、结构要点和真实库的检查结果。
 */
export const searchSchema = (
    diagram: Diagram,
    entries: ProjectSchemaMapEntry[],
    dbState: MapDbState | undefined,
    args: Record<string, unknown>
) => {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    const domain = typeof args.domain === 'string' ? args.domain.trim() : '';
    const limit = Math.min(
        MAX_LIMIT,
        Math.max(1, Number(args.limit) || DEFAULT_LIMIT)
    );
    const structure = buildStructureMap(diagram);
    const tables = new Map((diagram.tables ?? []).map((t) => [tableKey(t), t]));
    const byTable = new Map(entries.map((e) => [e.table, e]));
    const inDomain = (key: string) =>
        !domain || byTable.get(key)?.domain === domain;
    const terms = schemaSearchTerms(query);

    let hits: Hit[];
    if (terms.length) {
        hits = structure
            .filter((s) => inDomain(s.key))
            .map((s) =>
                scoreTable(tables.get(s.key)!, s.key, byTable.get(s.key), terms)
            )
            .filter((h) => h.score > 0)
            .sort((a, b) => b.score - a.score || a.key.localeCompare(b.key))
            .slice(0, limit);
    } else if (domain) {
        hits = structure
            .filter((s) => inDomain(s.key))
            .slice(0, args.limit === undefined ? MAX_DOMAIN_LIST : limit)
            .map((s) => ({ key: s.key, score: 0, reasons: [] }));
    } else {
        return { error: 'query 和 domain 至少传一个' };
    }

    const check = usableCheck(dbState);
    const structureByKey = new Map(structure.map((s) => [s.key, s]));
    const results = hits.map((hit) => {
        const s = structureByKey.get(hit.key)!;
        const entry = byTable.get(hit.key);
        const db = check?.tables[hit.key];
        const diff = check?.diff?.tables.find((d) => d.table === hit.key);
        const notInDb = check?.diff?.designOnlyTables.includes(hit.key);
        return {
            table: hit.key,
            ...(s.kind !== 'table' ? { kind: s.kind } : {}),
            ...(hit.reasons.length ? { why: hit.reasons } : {}),
            ...(s.comment ? { comment: s.comment } : {}),
            ...(entry?.domain ? { domain: entry.domain } : {}),
            ...(entry?.summary ? { summary: entry.summary } : {}),
            ...(entry?.terms.length ? { terms: entry.terms } : {}),
            fieldCount: s.fieldCount,
            ...(s.primaryKey.length ? { primaryKey: s.primaryKey } : {}),
            ...(s.timeFields.length ? { timeFields: s.timeFields } : {}),
            ...(s.statusFields.length ? { statusFields: s.statusFields } : {}),
            ...(s.softDelete ? { softDelete: s.softDelete } : {}),
            ...(s.relations.length ? { relations: s.relations } : {}),
            ...(s.referencedBy.length
                ? { referencedBy: s.referencedBy.slice(0, 5) }
                : {}),
            ...(db ? { db } : {}),
            ...(notInDb ? { notInDb: true } : {}),
            ...(diff
                ? {
                      dbDiff: {
                          ...(diff.designOnly.length
                              ? { missingInDb: diff.designOnly }
                              : {}),
                          ...(diff.dbOnly.length
                              ? { onlyInDb: diff.dbOnly }
                              : {}),
                          ...(diff.changed.length
                              ? { changed: diff.changed }
                              : {}),
                      },
                  }
                : {}),
        };
    });

    return {
        ...(domain ? { domain } : {}),
        results,
        ...(check
            ? {
                  dbCheckedBy: `${check.connection}，${localMinute(check.checkedAt)}`,
              }
            : {}),
        notes: [
            ...(entries.length
                ? []
                : ['库表地图的业务说明还没生成，只按表名、注释和字段匹配']),
            '需要完整字段时用 get_tables；db、notInDb、dbDiff 来自真实库检查，写 SQL 前仍以 get_db_schema 为准',
        ],
    };
};

export const searchSchemaTool = (
    diagram: Diagram,
    entries: ProjectSchemaMapEntry[],
    dbState: MapDbState | undefined,
    args: Record<string, unknown>
): AiToolResult => {
    const result = searchSchema(diagram, entries, dbState, args);
    if ('error' in result) return { text: result.error ?? '', isError: true };
    if (!result.results.length) {
        return {
            text: JSON.stringify({
                results: [],
                hint: '没有匹配的表，换个说法、用英文表名关键词，或用 get_diagram_overview 浏览',
            }),
        };
    }
    return { text: JSON.stringify(result) };
};

/** 各业务域的表数，按表数从多到少排列；没写业务域的算“未分类”。 */
export const schemaMapDomains = (entries: ProjectSchemaMapEntry[]) => {
    const counts = new Map<string, number>();
    for (const e of entries) {
        const domain = e.domain || '未分类';
        counts.set(domain, (counts.get(domain) ?? 0) + 1);
    }
    return [...counts.entries()].sort(
        (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
    );
};

/** 随消息发送的业务域目录，让助手先知道项目有哪些业务。 */
export const schemaMapDirectory = (entries?: ProjectSchemaMapEntry[]) => {
    if (!entries?.length) return '';
    const domains = schemaMapDomains(entries);
    const shown = domains
        .slice(0, MAX_DIRECTORY_DOMAINS)
        .map(([d, n]) => `${d}（${n}）`)
        .join('、');
    const more =
        domains.length > MAX_DIRECTORY_DOMAINS
            ? ` 等 ${domains.length} 个`
            : '';
    return `库表地图：共 ${entries.length} 张表，业务域：${shown}${more}。用户用业务说法提到表时，先用 search_schema 查找。`;
};
