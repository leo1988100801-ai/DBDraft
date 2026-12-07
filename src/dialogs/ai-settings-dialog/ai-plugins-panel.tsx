import React, { useCallback, useEffect, useState } from 'react';
import {
    ArrowLeft,
    ChevronDown,
    ChevronRight,
    CircleAlert,
    RefreshCw,
    Search,
} from 'lucide-react';
import { Button } from '@/components/button/button';
import { Input } from '@/components/input/input';
import { Checkbox } from '@/components/checkbox/checkbox';
import type {
    AiInstalledPlugin,
    AiMarketPlugin,
    AiPluginPreview,
    AiPluginsBridge,
} from '@/lib/ai/ai-bridge';
import { useAiSettings } from '@/lib/ai/ai-settings-store';
import { databasesLabel, errorText } from '@/lib/ai/skill-format';
import { pluginSourceLabel, pluginToolsLabel } from '@/lib/ai/plugin-format';
import { AiPluginChecks } from './ai-plugin-checks';

const actionOf = (plugin: AiMarketPlugin) => {
    if (!plugin.installedVersion) return '安装';
    return plugin.installedVersion === plugin.version
        ? '重新安装'
        : `更新到 v${plugin.version}`;
};

const InstalledRow: React.FC<{
    plugin: AiInstalledPlugin;
    busy: boolean;
    onToggle: (enabled: boolean) => void;
    onUninstall: () => void;
}> = ({ plugin, busy, onToggle, onUninstall }) => {
    const [open, setOpen] = useState(false);
    const [confirming, setConfirming] = useState(false);
    return (
        <div className="flex flex-col gap-1 rounded-md border px-2.5 py-2 text-sm">
            <div className="flex items-start gap-2">
                <Checkbox
                    className="mt-0.5"
                    checked={plugin.enabled && !plugin.error}
                    disabled={busy || !!plugin.error}
                    onCheckedChange={(v) => onToggle(v === true)}
                    title={plugin.enabled ? '停用' : '启用'}
                />
                <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{plugin.title}</span>
                        <span className="font-mono text-[12px] text-muted-foreground">
                            {plugin.name} · v{plugin.version}
                        </span>
                        <span className="rounded bg-muted px-1.5 text-[11px] text-muted-foreground">
                            {plugin.source.kind === 'official'
                                ? '官方'
                                : 'GitHub'}
                        </span>
                        {!plugin.enabled ? (
                            <span className="text-[11px] text-muted-foreground">
                                已停用
                            </span>
                        ) : null}
                    </div>
                    <div className="text-xs text-muted-foreground">
                        {plugin.description}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                        工具：{pluginToolsLabel(plugin.tools)} ·{' '}
                        {databasesLabel(plugin.databases)} ·{' '}
                        {pluginSourceLabel(plugin.source)}
                    </div>
                    {plugin.error ? (
                        <div className="mt-0.5 flex items-start gap-1 text-xs text-destructive">
                            <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                            {plugin.error}
                        </div>
                    ) : null}
                </div>
                {confirming ? (
                    <div className="flex shrink-0 gap-1.5">
                        <Button
                            size="sm"
                            variant="destructive"
                            className="h-7 text-xs"
                            disabled={busy}
                            onClick={onUninstall}
                        >
                            确认卸载
                        </Button>
                        <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 text-xs"
                            onClick={() => setConfirming(false)}
                        >
                            取消
                        </Button>
                    </div>
                ) : (
                    <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 shrink-0 text-xs text-muted-foreground hover:text-destructive"
                        disabled={busy}
                        onClick={() => setConfirming(true)}
                    >
                        卸载
                    </Button>
                )}
            </div>
            {plugin.checks.length ? (
                <>
                    <button
                        type="button"
                        className="flex items-center gap-1 self-start text-xs text-muted-foreground hover:text-foreground"
                        onClick={() => setOpen(!open)}
                    >
                        {open ? (
                            <ChevronDown className="size-3" />
                        ) : (
                            <ChevronRight className="size-3" />
                        )}
                        安装时的检查结果
                    </button>
                    {open ? <AiPluginChecks checks={plugin.checks} /> : null}
                </>
            ) : null}
        </div>
    );
};

const PreviewView: React.FC<{
    preview: AiPluginPreview;
    busy: boolean;
    onInstall: () => void;
    onBack: () => void;
}> = ({ preview, busy, onInstall, onBack }) => {
    const { manifest } = preview;
    return (
        <div className="flex flex-col gap-3 text-sm">
            <div className="flex items-center gap-2">
                <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 gap-1 px-2"
                    disabled={busy}
                    onClick={onBack}
                >
                    <ArrowLeft className="size-4" />
                    返回
                </Button>
                <span className="font-medium">{manifest?.title ?? '插件'}</span>
                {manifest ? (
                    <span className="font-mono text-xs text-muted-foreground">
                        {manifest.name} · v{manifest.version}
                    </span>
                ) : null}
            </div>
            <div className="flex flex-col gap-1 rounded-md border px-3 py-2 text-xs">
                <div className="text-muted-foreground">
                    {pluginSourceLabel(preview.source)}
                    {preview.source.kind === 'github' ? (
                        <span className="ml-1 font-mono">
                            （{preview.source.url}）
                        </span>
                    ) : null}
                </div>
                {manifest ? (
                    <>
                        <div>{manifest.description}</div>
                        <div className="text-muted-foreground">
                            {databasesLabel(manifest.databases)}
                            {manifest.author
                                ? ` · 作者 ${manifest.author}`
                                : ''}
                            {` · ${preview.files.length} 个文件`}
                        </div>
                        <div className="mt-1 flex flex-col gap-0.5">
                            <span className="text-muted-foreground">
                                提供给助手的工具：
                            </span>
                            {manifest.tools.map((tool) => (
                                <div key={tool.name}>
                                    <span className="font-mono">
                                        {tool.name}
                                    </span>
                                    <span className="text-muted-foreground">
                                        {' '}
                                        {tool.description}
                                    </span>
                                </div>
                            ))}
                        </div>
                    </>
                ) : null}
            </div>
            <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium">安装检查</span>
                <AiPluginChecks
                    checks={preview.checks}
                    className="rounded-md border px-3 py-2"
                />
            </div>
            {preview.replaces ? (
                <div className="text-xs text-amber-700">
                    会替换已安装的 v{preview.replaces.version}（
                    {pluginSourceLabel(preview.replaces.source)}）。
                </div>
            ) : null}
            {preview.blocked ? (
                <div className="text-xs text-destructive">
                    没有通过检查，不能安装。
                </div>
            ) : (
                <>
                    {preview.source.kind === 'github' ? (
                        <div className="text-xs text-amber-700">
                            这个插件不是 DBDraft
                            官方插件。检查只能尽量拦截问题，不能保证安全，请只安装你信任的作者的插件。
                        </div>
                    ) : null}
                    <div>
                        <Button size="sm" disabled={busy} onClick={onInstall}>
                            {busy ? '安装中…' : '安装'}
                        </Button>
                    </div>
                </>
            )}
        </div>
    );
};

export const AiPluginsPanel: React.FC<{ plugins: AiPluginsBridge }> = ({
    plugins,
}) => {
    const { settings } = useAiSettings();
    const models = settings?.models ?? [];
    const [installed, setInstalled] = useState<AiInstalledPlugin[]>([]);
    const [available, setAvailable] = useState<AiMarketPlugin[]>([]);
    const [sourceError, setSourceError] = useState<string>();
    const [query, setQuery] = useState('');
    const [loading, setLoading] = useState(false);
    const [busy, setBusy] = useState<string>();
    const [error, setError] = useState<string>();
    const [notice, setNotice] = useState<string>();
    const [githubUrl, setGithubUrl] = useState('');
    const [reviewModel, setReviewModel] = useState('');
    const [preview, setPreview] = useState<AiPluginPreview>();

    const load = useCallback(
        async (refresh = false) => {
            setLoading(true);
            try {
                const [list, result] = await Promise.all([
                    plugins.list(),
                    plugins.search({ query, refresh }),
                ]);
                setInstalled(list);
                setAvailable(result.plugins);
                setSourceError(result.source.error);
            } catch (e) {
                setError(errorText(e));
            } finally {
                setLoading(false);
            }
        },
        [plugins, query]
    );

    useEffect(() => {
        const timer = setTimeout(() => void load(), 250);
        return () => clearTimeout(timer);
    }, [load]);

    const run = async (label: string, fn: () => Promise<void>) => {
        setBusy(label);
        setError(undefined);
        setNotice(undefined);
        try {
            await fn();
        } catch (e) {
            setError(errorText(e));
        } finally {
            setBusy(undefined);
        }
    };

    const closePreview = () => {
        if (preview?.token) void plugins.cancelInstall(preview.token);
        setPreview(undefined);
    };

    const install = () =>
        run('install', async () => {
            if (!preview?.token) return;
            setInstalled(await plugins.confirmInstall(preview.token));
            setNotice(
                `已安装 ${preview.manifest?.title ?? ''}，从下一条消息起助手就能使用它的工具。`
            );
            setPreview(undefined);
            await load();
        });

    if (preview) {
        return (
            <PreviewView
                preview={preview}
                busy={busy === 'install'}
                onInstall={() => void install()}
                onBack={closePreview}
            />
        );
    }

    const defaultModel =
        models.find((m) => m.id === settings?.defaultModelId) ?? models[0];

    return (
        <div className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto pr-1 text-sm">
            <div className="text-xs text-muted-foreground">
                插件给 AI
                助手增加数据库设计相关的工具（如命名检查、容量估算）。插件在单独的受限进程里运行，只能根据参数计算，不能联网、读写文件或执行命令，也读不到
                API Key。安装、启用或停用后，从下一条消息起生效。
            </div>
            {error ? (
                <div className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {error}
                </div>
            ) : null}
            {notice ? (
                <div className="rounded-md bg-green-500/10 px-3 py-2 text-xs text-green-700">
                    {notice}
                </div>
            ) : null}

            <section className="flex flex-col gap-1.5">
                <div className="text-xs font-medium">
                    已安装{installed.length ? `（${installed.length}）` : ''}
                </div>
                {installed.length === 0 ? (
                    <div className="text-xs text-muted-foreground">
                        还没有安装插件。
                    </div>
                ) : (
                    installed.map((plugin) => (
                        <InstalledRow
                            key={plugin.name}
                            plugin={plugin}
                            busy={!!busy}
                            onToggle={(enabled) =>
                                void run('toggle', async () =>
                                    setInstalled(
                                        await plugins.setEnabled(
                                            plugin.name,
                                            enabled
                                        )
                                    )
                                )
                            }
                            onUninstall={() =>
                                void run('uninstall', async () => {
                                    setInstalled(
                                        await plugins.uninstall(plugin.name)
                                    );
                                    await load();
                                })
                            }
                        />
                    ))
                )}
            </section>

            <section className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2">
                    <span className="text-xs font-medium">官方插件</span>
                    <div className="relative flex-1">
                        <Search className="absolute left-2 top-2 size-4 text-muted-foreground" />
                        <Input
                            className="h-8 pl-8 text-xs"
                            placeholder="搜索名称、说明、标签或工具"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                        />
                    </div>
                    <Button
                        size="sm"
                        variant="ghost"
                        className="h-8 gap-1 px-2 text-xs"
                        disabled={loading}
                        onClick={() => void load(true)}
                    >
                        <RefreshCw className="size-3.5" />
                        刷新
                    </Button>
                </div>
                {sourceError ? (
                    <div className="text-xs text-amber-700">
                        官方插件市场读取失败：{sourceError}
                    </div>
                ) : available.length === 0 && !loading ? (
                    <div className="py-3 text-center text-xs text-muted-foreground">
                        {query.trim()
                            ? '没有找到匹配的插件'
                            : '官方插件市场里暂时还没有插件'}
                    </div>
                ) : null}
                {available.map((plugin) => (
                    <div
                        key={plugin.name}
                        className="flex items-start gap-2 rounded-md border px-2.5 py-2"
                    >
                        <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium">
                                    {plugin.title}
                                </span>
                                <span className="font-mono text-[12px] text-muted-foreground">
                                    {plugin.name}
                                </span>
                                <span className="text-[11px] text-muted-foreground">
                                    {databasesLabel(plugin.databases)} · v
                                    {plugin.version}
                                </span>
                                {plugin.installedVersion ? (
                                    <span className="text-[11px] text-green-700">
                                        已安装 v{plugin.installedVersion}
                                    </span>
                                ) : plugin.conflict ? (
                                    <span className="text-[11px] text-amber-700">
                                        已从 GitHub 装了同名插件
                                    </span>
                                ) : null}
                            </div>
                            <div className="text-xs text-muted-foreground">
                                {plugin.description}
                            </div>
                            <div className="text-[11px] text-muted-foreground">
                                工具：{pluginToolsLabel(plugin.tools)}
                            </div>
                        </div>
                        <Button
                            size="sm"
                            variant="outline"
                            className="h-7 shrink-0 text-xs"
                            disabled={!!busy}
                            onClick={() =>
                                void run(`official:${plugin.name}`, async () =>
                                    setPreview(
                                        await plugins.prepareOfficial(
                                            plugin.name
                                        )
                                    )
                                )
                            }
                        >
                            {busy === `official:${plugin.name}`
                                ? '检查中…'
                                : actionOf(plugin)}
                        </Button>
                    </div>
                ))}
            </section>

            <section className="flex flex-col gap-1.5">
                <div className="text-xs font-medium">从 GitHub 添加</div>
                <div className="flex items-center gap-2">
                    <Input
                        className="h-8 flex-1 text-xs"
                        placeholder="https://github.com/作者/仓库，或 …/tree/分支/插件目录"
                        value={githubUrl}
                        onChange={(e) => setGithubUrl(e.target.value)}
                    />
                    <select
                        className="h-8 max-w-40 rounded-md border bg-background px-2 text-xs"
                        value={reviewModel || defaultModel?.id || ''}
                        onChange={(e) => setReviewModel(e.target.value)}
                        title="用于审查插件的模型"
                        disabled={models.length === 0}
                    >
                        {models.length === 0 ? (
                            <option value="">没有模型</option>
                        ) : null}
                        {models.map((m) => (
                            <option key={m.id} value={m.id}>
                                {m.name}
                            </option>
                        ))}
                    </select>
                    <Button
                        size="sm"
                        className="h-8 text-xs"
                        disabled={
                            !!busy || !githubUrl.trim() || models.length === 0
                        }
                        onClick={() =>
                            void run('github', async () =>
                                setPreview(
                                    await plugins.prepareGithub(
                                        githubUrl.trim(),
                                        reviewModel || defaultModel?.id
                                    )
                                )
                            )
                        }
                    >
                        {busy === 'github' ? '检查中…' : '检查并添加'}
                    </Button>
                </div>
                <div className="text-xs text-muted-foreground">
                    {models.length === 0
                        ? '需要先在「模型」页添加模型，才能审查 GitHub 上的插件。'
                        : '会固定到当前提交，依次做清单与代码规则检查、用所选模型审查用途和代码（会消耗少量额度），与数据库设计无关或有可疑行为的插件不能安装。'}
                </div>
            </section>
        </div>
    );
};
