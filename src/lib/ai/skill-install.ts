import { aiBridge } from './ai-settings-store';
import type { AiToolResult } from './ai-tools';
import {
    appendSkillInstall,
    getChat,
    updateSkillInstall,
    type SkillInstallItem,
} from './ai-chat-store';
import { saveProjectSkill } from './project-skills';
import { errorText } from './skill-format';

/** Waiting install_skill calls, keyed by the card id. */
const pending = new Map<
    string,
    { key: string; resolve: (result: AiToolResult) => void }
>();

const settle = (itemId: string, result: AiToolResult) => {
    const entry = pending.get(itemId);
    if (!entry) return;
    pending.delete(itemId);
    entry.resolve(result);
};

const findItem = (key: string, itemId: string) =>
    getChat(key).items.find(
        (item): item is SkillInstallItem =>
            item.kind === 'skill-install' && item.id === itemId
    );

export const requestSkillInstall = async (
    key: string,
    input: Record<string, unknown>
): Promise<AiToolResult> => {
    const market = aiBridge?.market;
    if (!market) return { text: '当前环境不支持 Skill 市场', isError: true };
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) return { text: 'name 不能为空', isError: true };
    const source = typeof input.source === 'string' ? input.source : '';
    const { skills } = await market.search({});
    const candidates = skills.filter(
        (s) => s.name === name && (!source || s.source === source)
    );
    if (candidates.length === 0) {
        return {
            text: `Skill 市场里没有找到 ${name}，请先用 search_skill_market 确认名称和来源`,
            isError: true,
        };
    }
    const official = candidates.filter((s) => s.official);
    if (!source && candidates.length > 1 && official.length !== 1) {
        return {
            text: `多个来源都有 ${name}，请传 source：${candidates.map((s) => s.source).join('、')}`,
            isError: true,
        };
    }
    const skill =
        official.length === 1 && !source ? official[0] : candidates[0];
    const itemId = appendSkillInstall(key, {
        source: skill.source,
        sourceTitle: skill.sourceTitle,
        official: skill.official,
        name: skill.name,
        title: skill.title,
        description: skill.description,
        databases: skill.databases,
        version: skill.version,
    });
    void market
        .read(skill.source, skill.name)
        .then((content) => updateSkillInstall(key, itemId, { content }))
        .catch((error) =>
            updateSkillInstall(key, itemId, {
                error: errorText(error),
            })
        );
    return new Promise((resolve) => {
        pending.set(itemId, { key, resolve });
    });
};

export const approveSkillInstall = async (
    key: string,
    itemId: string,
    scope: 'global' | 'project'
) => {
    const market = aiBridge?.market;
    const item = findItem(key, itemId);
    if (!market || !item || item.status !== 'confirm') return;
    updateSkillInstall(key, itemId, { status: 'installing', scope });
    try {
        const preview = await market.prepareInstall(item.source, item.name);
        if (!preview.meta) {
            await market.cancelInstall(preview.token);
            throw new Error(preview.error ?? 'Skill 格式不正确');
        }
        if (scope === 'project') {
            try {
                saveProjectSkill(preview.content, preview.meta.name);
            } finally {
                await market.cancelInstall(preview.token);
            }
        } else {
            await market.confirmInstall({ token: preview.token });
        }
        updateSkillInstall(key, itemId, { status: 'installed' });
        settle(itemId, {
            text: `已安装 ${item.name}（${scope === 'project' ? '本项目' : '本机所有项目'}），从用户的下一条消息起生效，本轮还不能加载它。`,
        });
    } catch (error) {
        const message = errorText(error);
        updateSkillInstall(key, itemId, { status: 'failed', error: message });
        settle(itemId, { text: `安装失败：${message}`, isError: true });
    }
};

export const rejectSkillInstall = (key: string, itemId: string) => {
    if (!pending.has(itemId)) return;
    updateSkillInstall(key, itemId, { status: 'rejected' });
    settle(itemId, { text: '用户拒绝安装这个 Skill，不要再次尝试安装。' });
};

/** The conversation ended; pending confirmations are dropped. */
export const abortSkillInstalls = (key: string) => {
    for (const [itemId, entry] of pending) {
        if (entry.key !== key) continue;
        if (findItem(key, itemId)?.status === 'installing') continue;
        updateSkillInstall(key, itemId, { status: 'rejected' });
        settle(itemId, { text: '对话已结束' });
    }
};
