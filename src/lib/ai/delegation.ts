import type { Diagram } from '@/lib/domain/diagram';
import { AI_AGENTS, agentInfo } from './ai-bridge';
import { aiBridge } from './ai-settings-store';
import type { AiToolResult } from './ai-tools';
import { tableDetails } from './ai-tools';
import {
    appendDelegation,
    getChat,
    updateDelegation,
    type DelegationItem,
} from './ai-chat-store';

/** Waiting tool calls, keyed by the delegation card id. */
const pending = new Map<
    string,
    {
        key: string;
        task: string;
        files: { name: string; content: string }[];
        resolve: (result: AiToolResult) => void;
    }
>();

let progressSubscribed = false;
const subscribeProgress = () => {
    if (progressSubscribed || !aiBridge?.agents) return;
    progressSubscribed = true;
    aiBridge.agents.onProgress(({ id, text }) => {
        const entry = pending.get(id);
        if (!entry) return;
        updateDelegation(entry.key, id, (item) => ({
            progress: [...item.progress, text].slice(-50),
        }));
    });
};

const repoStorageKey = (projectKey: string) => `dbdraft-ai-repo:${projectKey}`;

/** The last repository chosen for this project; kept on this computer only. */
export const lastRepoFor = (projectKey: string) => {
    try {
        return localStorage.getItem(repoStorageKey(projectKey)) ?? undefined;
    } catch {
        return undefined;
    }
};

const findItem = (key: string, itemId: string) =>
    getChat(key).items.find(
        (item): item is DelegationItem =>
            item.kind === 'delegation' && item.id === itemId
    );

const settle = (itemId: string, result: AiToolResult) => {
    const entry = pending.get(itemId);
    if (!entry) return;
    pending.delete(itemId);
    entry.resolve(result);
};

export const requestDelegation = async (
    key: string,
    input: Record<string, unknown>,
    context: { diagram: Diagram; rulesText?: string }
): Promise<AiToolResult> => {
    const bridge = aiBridge?.agents;
    if (!bridge) return { text: '当前环境不支持委派外部 Agent', isError: true };
    const agent = AI_AGENTS.find((a) => a.id === input.agent);
    if (!agent) {
        return {
            text: `不支持的 agent：${String(input.agent)}，可选 ${AI_AGENTS.map((a) => a.id).join('、')}`,
            isError: true,
        };
    }
    const task = typeof input.task === 'string' ? input.task.trim() : '';
    if (!task) return { text: 'task 不能为空', isError: true };
    const summary =
        typeof input.summary === 'string' && input.summary.trim()
            ? input.summary.trim().slice(0, 200)
            : task.slice(0, 80);
    const status = await bridge.detect(agent.id);
    if (!status.available) {
        return {
            text: `${agent.label} 不可用：${status.reason ?? '未知原因'}。请告诉用户到「AI 设置 → 外部 Agent」检查，不要再次委派。`,
            isError: true,
        };
    }
    const names = Array.isArray(input.tables)
        ? input.tables.filter((n): n is string => typeof n === 'string')
        : [];
    const details = tableDetails(context.diagram, names);
    if (names.length && details.count === 0) {
        return {
            text: `找不到这些表：${details.missing.join('、')}`,
            isError: true,
        };
    }
    const rules = context.rulesText?.trim();
    const files = [
        {
            name: 'tables.json',
            content: JSON.stringify(details.value, null, 2),
        },
        ...(rules ? [{ name: 'project-rules.md', content: rules }] : []),
    ];
    const taskFile = [
        '# 任务',
        '',
        task,
        '',
        '# 材料（与本文件在同一目录）',
        '',
        `- tables.json：DBDraft 关系图中 ${details.count} 张表的完整结构（数据库类型：${context.diagram.databaseType}），包括字段、索引和关系。`,
        ...(rules
            ? ['- project-rules.md：这个项目的团队规范和长期记忆。']
            : []),
    ].join('\n');

    const itemId = appendDelegation(key, {
        agent: agent.id,
        summary,
        task,
        tables: names,
        tableCount: details.count,
        withRules: !!rules,
        needRepo: input.need_repo === true,
        repoDir: input.need_repo === true ? lastRepoFor(key) : undefined,
    });
    subscribeProgress();
    return new Promise((resolve) => {
        pending.set(itemId, { key, task: taskFile, files, resolve });
    });
};

export const setDelegationRepo = (
    key: string,
    itemId: string,
    repoDir: string | undefined
) => updateDelegation(key, itemId, { repoDir });

export const approveDelegation = async (key: string, itemId: string) => {
    const entry = pending.get(itemId);
    const item = findItem(key, itemId);
    const bridge = aiBridge?.agents;
    if (!entry || !item || item.status !== 'confirm' || !bridge) return;
    if (item.needRepo && !item.repoDir) return;
    if (item.repoDir) {
        try {
            localStorage.setItem(repoStorageKey(key), item.repoDir);
        } catch {
            // Remembering is optional.
        }
    }
    updateDelegation(key, itemId, { status: 'running', startedAt: Date.now() });
    let outcome;
    try {
        outcome = await bridge.run({
            id: itemId,
            agent: item.agent,
            task: entry.task,
            files: entry.files,
            repoDir: item.repoDir,
        });
    } catch (error) {
        outcome = {
            ok: false as const,
            error: error instanceof Error ? error.message : String(error),
            durationMs: 0,
            model: null,
        };
    }
    const seconds = Math.round(outcome.durationMs / 1000);
    if (outcome.ok) {
        updateDelegation(key, itemId, {
            status: 'done',
            result: outcome.text,
            durationMs: outcome.durationMs,
            model: outcome.model,
        });
        settle(itemId, {
            text: `${agentInfo(item.agent).label} 的结论（用时 ${seconds} 秒）：\n\n${outcome.text}`,
        });
        return;
    }
    updateDelegation(key, itemId, {
        status: outcome.cancelled ? 'cancelled' : 'failed',
        error: outcome.error,
        durationMs: outcome.durationMs,
        model: outcome.model,
    });
    settle(
        itemId,
        outcome.cancelled
            ? {
                  text: '用户取消了这次委派。不要再次委派，直接用你自己的能力继续。',
              }
            : { text: `委派失败：${outcome.error}`, isError: true }
    );
};

export const rejectDelegation = (key: string, itemId: string) => {
    if (!pending.has(itemId)) return;
    updateDelegation(key, itemId, { status: 'rejected' });
    settle(itemId, {
        text: '用户拒绝了这次委派。不要再次委派同一任务，直接用你自己的能力回答。',
    });
};

export const cancelDelegation = (itemId: string) =>
    aiBridge?.agents?.cancel(itemId);

/** The conversation ended or was stopped; nothing may keep waiting. */
export const abortDelegations = (key: string) => {
    for (const [itemId, entry] of pending) {
        if (entry.key !== key) continue;
        const item = findItem(key, itemId);
        if (item?.status === 'running') {
            void cancelDelegation(itemId);
        } else {
            updateDelegation(key, itemId, { status: 'cancelled' });
            settle(itemId, { text: '对话已结束' });
        }
    }
};
