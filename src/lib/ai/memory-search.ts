import type { ProjectAiSettings } from '@/lib/desktop/project/project-file';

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
