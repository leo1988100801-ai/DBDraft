import { aiBridge } from './ai-settings-store';
import type { AiToolResult } from './ai-tools';
import {
    appendPluginInstall,
    getChat,
    updatePluginInstall,
    type PluginInstallItem,
} from './ai-chat-store';
import { errorText } from './skill-format';

/** Waiting install_plugin calls, keyed by the card id. */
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
        (item): item is PluginInstallItem =>
            item.kind === 'plugin-install' && item.id === itemId
    );

/** Only official plugins can be installed from the conversation. */
export const requestPluginInstall = async (
    key: string,
    input: Record<string, unknown>
): Promise<AiToolResult> => {
    const plugins = aiBridge?.plugins;
    if (!plugins) return { text: '当前环境不支持插件', isError: true };
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) return { text: 'name 不能为空', isError: true };
    const { source, plugins: found } = await plugins.search({});
    if (source.error) {
        return {
            text: `官方插件市场读取失败：${source.error}`,
            isError: true,
        };
    }
    const plugin = found.find((p) => p.name === name);
    if (!plugin) {
        return {
            text: `官方插件市场里没有 ${name}，请先用 search_plugin_market 确认名称`,
            isError: true,
        };
    }
    const itemId = appendPluginInstall(key, {
        name: plugin.name,
        title: plugin.title,
        description: plugin.description,
        databases: plugin.databases,
        version: plugin.version,
        tools: plugin.tools,
    });
    const result = new Promise<AiToolResult>((resolve) => {
        pending.set(itemId, { key, resolve });
    });
    plugins
        .prepareOfficial(plugin.name)
        .then((preview) => {
            if (!pending.has(itemId)) {
                if (preview.token) void plugins.cancelInstall(preview.token);
                return;
            }
            if (preview.blocked || !preview.token) {
                updatePluginInstall(key, itemId, {
                    status: 'blocked',
                    checks: preview.checks,
                });
                settle(itemId, {
                    text: `${name} 没有通过安装检查，不能安装：${preview.checks
                        .filter((c) => c.status === 'fail')
                        .map((c) => c.detail)
                        .join('；')}`,
                    isError: true,
                });
                return;
            }
            updatePluginInstall(key, itemId, {
                status: 'confirm',
                checks: preview.checks,
                token: preview.token,
            });
        })
        .catch((error) => {
            const message = errorText(error);
            updatePluginInstall(key, itemId, {
                status: 'failed',
                error: message,
            });
            settle(itemId, { text: `安装失败：${message}`, isError: true });
        });
    return result;
};

export const approvePluginInstall = async (key: string, itemId: string) => {
    const plugins = aiBridge?.plugins;
    const item = findItem(key, itemId);
    if (!plugins || !item?.token || item.status !== 'confirm') return;
    updatePluginInstall(key, itemId, { status: 'installing' });
    try {
        await plugins.confirmInstall(item.token);
        updatePluginInstall(key, itemId, {
            status: 'installed',
            token: undefined,
        });
        settle(itemId, {
            text: `已安装插件 ${item.name}，它的工具从用户的下一条消息起可用，本轮还不能调用。`,
        });
    } catch (error) {
        const message = errorText(error);
        updatePluginInstall(key, itemId, { status: 'failed', error: message });
        settle(itemId, { text: `安装失败：${message}`, isError: true });
    }
};

export const rejectPluginInstall = (key: string, itemId: string) => {
    if (!pending.has(itemId)) return;
    const item = findItem(key, itemId);
    if (item?.token) void aiBridge?.plugins?.cancelInstall(item.token);
    updatePluginInstall(key, itemId, {
        status: 'rejected',
        token: undefined,
    });
    settle(itemId, { text: '用户拒绝安装这个插件，不要再次尝试安装。' });
};

/** The conversation ended; pending confirmations are dropped. */
export const abortPluginInstalls = (key: string) => {
    for (const [itemId, entry] of pending) {
        if (entry.key !== key) continue;
        const item = findItem(key, itemId);
        if (item?.status === 'installing') continue;
        if (item?.token) void aiBridge?.plugins?.cancelInstall(item.token);
        updatePluginInstall(key, itemId, {
            status: 'rejected',
            token: undefined,
        });
        settle(itemId, { text: '对话已结束' });
    }
};
