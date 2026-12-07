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
    if (memories.some((m) => m.text === text)) {
        return { ok: false, error: '已有相同的记忆' };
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
            m.id === id ? { ...m, text } : m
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

/** The block sent to the assistant; empty when there is nothing to say. */
export const projectMemoryText = (ai?: ProjectAiSettings) => {
    const parts: string[] = [];
    if (ai?.rules?.trim()) parts.push(`项目规范：\n${ai.rules.trim()}`);
    if (ai?.memories?.length) {
        parts.push(
            `项目记忆：\n${ai.memories.map((m) => `- ${m.text}`).join('\n')}`
        );
    }
    return parts.join('\n\n');
};
