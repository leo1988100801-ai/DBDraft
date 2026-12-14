import { generateId } from '@/lib/utils';
import {
    MAX_AI_MEMORIES,
    MAX_AI_MEMORY_LENGTH,
    MAX_AI_RULES_LENGTH,
    type ProjectAiMemory,
    type ProjectAiSettings,
} from '@/lib/desktop/project/project-file';
import {
    getProjectAi,
    updateProjectAi,
} from '@/lib/desktop/project/project-store';
import { schemaMapDirectory } from './schema-search';

const SECRET_PATTERNS: [RegExp, string | ((...m: string[]) => string)][] = [
    [/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-***'],
    [/\b(LTAI|AKIA|AKID)[A-Za-z0-9]{12,}\b/g, '<AccessKeyId>'],
    [
        /\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key(?:[_-]?(?:id|secret))?|secret[_-]?key)(\s*[:=：]\s*)("[^"]*"|'[^']*'|\S+)/gi,
        (_m, key: string, sep: string) => `${key}${sep}***`,
    ],
    [/(:\/\/[^:/\s@]+:)[^@\s/]+@/g, '$1***@'],
];

/** Masks things that look like credentials before they are stored or shared. */
export const maskSecrets = (text: string) => {
    let masked = text;
    for (const [pattern, replacement] of SECRET_PATTERNS) {
        masked = masked.replace(
            pattern,
            replacement as (substring: string, ...args: string[]) => string
        );
    }
    return { text: masked, masked: masked !== text };
};

const bigrams = (text: string) => {
    const s = text.toLowerCase().replace(/[\s，。；、,.;:：()（）]/g, '');
    const grams = new Set<string>();
    for (let i = 0; i < s.length - 1; i++) grams.add(s.slice(i, i + 2));
    return grams;
};

/** Dice similarity of character bigrams; reworded duplicates score high. */
export const textSimilarity = (a: string, b: string) => {
    const x = bigrams(a);
    const y = bigrams(b);
    if (!x.size || !y.size) return a === b ? 1 : 0;
    let common = 0;
    for (const g of x) if (y.has(g)) common++;
    return (2 * common) / (x.size + y.size);
};

const DUPLICATE_SIMILARITY = 0.8;

export const findSimilarMemory = (memories: ProjectAiMemory[], text: string) =>
    memories.find((m) => textSimilarity(m.text, text) >= DUPLICATE_SIMILARITY);

export type AddMemoryResult =
    | { ok: true; memory: ProjectAiMemory; masked: boolean }
    | { ok: false; error: string };

export const addMemory = (
    raw: string,
    source: ProjectAiMemory['source']
): AddMemoryResult => {
    const ai = getProjectAi();
    if (!ai) return { ok: false, error: '当前没有打开项目' };
    const trimmed = raw.trim();
    if (!trimmed) return { ok: false, error: '记忆内容不能为空' };
    if (trimmed.length > MAX_AI_MEMORY_LENGTH) {
        return {
            ok: false,
            error: `一条记忆最多 ${MAX_AI_MEMORY_LENGTH} 个字，请拆成几条或精简`,
        };
    }
    const memories = ai.memories ?? [];
    if (memories.length >= MAX_AI_MEMORIES) {
        return {
            ok: false,
            error: `项目记忆已满（${MAX_AI_MEMORIES} 条），请先在“项目记忆”里清理`,
        };
    }
    const { text, masked } = maskSecrets(trimmed);
    const similar = findSimilarMemory(memories, text);
    if (similar) {
        return { ok: false, error: `已有相近的记忆：${similar.text}` };
    }
    const memory: ProjectAiMemory = {
        id: generateId(),
        text,
        source,
        createdAt: new Date().toISOString(),
    };
    updateProjectAi({ memories: [...memories, memory] });
    return { ok: true, memory, masked };
};

export const updateMemory = (id: string, raw: string) => {
    const ai = getProjectAi();
    if (!ai) return;
    const text = maskSecrets(raw.trim().slice(0, MAX_AI_MEMORY_LENGTH)).text;
    if (!text) return removeMemory(id);
    updateProjectAi({
        memories: (ai.memories ?? []).map((m) =>
            m.id === id
                ? { ...m, text, updatedAt: new Date().toISOString() }
                : m
        ),
    });
};

export const removeMemory = (id: string) => {
    const ai = getProjectAi();
    if (!ai) return;
    updateProjectAi({
        memories: (ai.memories ?? []).filter((m) => m.id !== id),
    });
};

export const setProjectRules = (raw: string) => {
    const { text, masked } = maskSecrets(raw.slice(0, MAX_AI_RULES_LENGTH));
    updateProjectAi({ rules: text.trim() ? text : undefined });
    return masked;
};

const RECENT_ARCHIVE_TITLES = 5;

/** The block sent to the assistant; empty when there is nothing to say. */
export const projectMemoryText = (ai?: ProjectAiSettings) => {
    const parts: string[] = [];
    if (ai?.rules?.trim()) parts.push(`项目规范：\n${ai.rules.trim()}`);
    if (ai?.memories?.length) {
        parts.push(
            `项目记忆：\n${ai.memories.map((m) => `- ${m.text}`).join('\n')}`
        );
    }
    const archives = ai?.archives ?? [];
    if (archives.length) {
        const recent = archives
            .slice(-RECENT_ARCHIVE_TITLES)
            .reverse()
            .map((a) => `${a.createdAt.slice(0, 10)} ${a.title}`)
            .join('；');
        parts.push(
            `历史对话摘要：共 ${archives.length} 条，需要时用 search_memory 查询。最近：${recent}`
        );
    }
    const directory = schemaMapDirectory(ai?.schemaMap?.entries);
    if (directory) parts.push(directory);
    return parts.join('\n\n');
};

/** Terms for matching Chinese and Latin text without a tokenizer. */
const searchTerms = (query: string) => {
    const words = query
        .toLowerCase()
        .split(/[\s,，。；;、:：!！?？()（）"'“”‘’`]+/)
        .filter(Boolean);
    const terms = new Set<string>();
    for (const word of words) {
        if (/[\u4e00-\u9fff]/.test(word) && word.length > 2) {
            for (let i = 0; i < word.length - 1; i++) {
                terms.add(word.slice(i, i + 2));
            }
        } else {
            terms.add(word);
        }
    }
    return [...terms];
};

const score = (text: string, terms: string[]) => {
    const haystack = text.toLowerCase();
    return terms.reduce((n, t) => n + (haystack.includes(t) ? 1 : 0), 0);
};

export interface MemorySearchHit {
    kind: 'memory' | 'archive';
    id: string;
    text: string;
    score: number;
}

/** Keyword search over long-term and cold memory. */
export const searchMemory = (
    ai: ProjectAiSettings | undefined,
    query: string,
    limit = 5
): MemorySearchHit[] => {
    const terms = searchTerms(query);
    if (!terms.length) return [];
    const hits: MemorySearchHit[] = [
        ...(ai?.memories ?? []).map((m) => ({
            kind: 'memory' as const,
            id: m.id,
            text: m.text,
            score: score(m.text, terms),
        })),
        ...(ai?.archives ?? []).map((a) => {
            const text = [
                `${a.createdAt.slice(0, 10)} ${a.title}`,
                a.summary,
                ...a.decisions.map((d) => `决定：${d}`),
                a.tables.length ? `涉及表：${a.tables.join('、')}` : '',
            ]
                .filter(Boolean)
                .join('\n');
            return {
                kind: 'archive' as const,
                id: a.id,
                text,
                score: score(text, terms),
            };
        }),
    ];
    return hits
        .filter((h) => h.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
};

/** Records that memories were relied on, so unused ones can be demoted. */
export const touchMemories = (ids: string[]) => {
    const ai = getProjectAi();
    if (!ai?.memories?.length || !ids.length) return;
    const used = new Set(ids);
    const now = new Date().toISOString();
    updateProjectAi({
        memories: ai.memories.map((m) =>
            used.has(m.id)
                ? { ...m, lastUsedAt: now, useCount: (m.useCount ?? 0) + 1 }
                : m
        ),
    });
};
