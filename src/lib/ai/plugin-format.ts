import type { AiPluginSource } from './ai-bridge';

export const pluginSourceLabel = (source: AiPluginSource) =>
    source.kind === 'official'
        ? 'DBDraft 官方插件'
        : `GitHub：${source.repo}${source.dir ? `/${source.dir}` : ''} @ ${source.commit.slice(0, 7)}`;

export const pluginToolsLabel = (tools: { name: string }[]) =>
    tools.map((t) => t.name).join('、');
