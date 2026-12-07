import React, { useEffect, useState } from 'react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/dialog/dialog';
import { Button } from '@/components/button/button';
import { Input } from '@/components/input/input';
import { Label } from '@/components/label/label';
import { Checkbox } from '@/components/checkbox/checkbox';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/select/select';
import { cn } from '@/lib/utils';
import {
    AI_API_LABELS,
    AI_VENDOR_PRESETS,
    vendorPreset,
    type AiApi,
    type AiModelConfig,
    type AiModelDraft,
    type AiTestResult,
    type AiVendor,
} from '@/lib/ai/ai-bridge';
import {
    aiBridge,
    closeAiSettingsDialog,
    setAiSettings,
    useAiSettings,
} from '@/lib/ai/ai-settings-store';
import { CircleAlert, CircleCheck, Plus, Star } from 'lucide-react';
import {
    Tabs,
    TabsContent,
    TabsList,
    TabsTrigger,
} from '@/components/tabs/tabs';
import { AiSkillsPanel } from './ai-skills-panel';
import { AiAgentsPanel } from './ai-agents-panel';
import { AiPluginsPanel } from './ai-plugins-panel';

const emptyDraft = (vendor: AiVendor = 'deepseek'): AiModelDraft => {
    const preset = vendorPreset(vendor);
    return {
        name: '',
        vendor,
        api: preset.api,
        baseURL: preset.baseURL,
        model: preset.models[0] ?? '',
        contextWindow: 128000,
        supportsImages: false,
        apiKey: '',
    };
};

const toDraft = (model: AiModelConfig): AiModelDraft => ({
    id: model.id,
    name: model.name,
    vendor: model.vendor,
    api: model.api,
    baseURL: model.baseURL,
    model: model.model,
    contextWindow: model.contextWindow,
    supportsImages: model.supportsImages,
    apiKey: '',
});

export const AiSettingsDialog: React.FC = () => {
    const { settings, runtime, dialogOpen } = useAiSettings();
    const models = settings?.models ?? [];
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [draft, setDraft] = useState<AiModelDraft>(emptyDraft());
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>();
    const [test, setTest] = useState<AiTestResult | null>(null);

    const selected = models.find((m) => m.id === selectedId);

    useEffect(() => {
        if (!dialogOpen) return;
        const first = models[0];
        setSelectedId(first?.id ?? null);
        setDraft(first ? toDraft(first) : emptyDraft());
        setError(undefined);
        setTest(null);
        // Only when the dialog opens; later list changes keep the selection.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [dialogOpen, settings === null]);

    const select = (model: AiModelConfig | null) => {
        setSelectedId(model?.id ?? null);
        setDraft(model ? toDraft(model) : emptyDraft());
        setError(undefined);
        setTest(null);
    };

    const patch = (value: Partial<AiModelDraft>) => {
        setDraft((d) => ({ ...d, ...value }));
        setTest(null);
    };

    const changeVendor = (vendor: AiVendor) => {
        const preset = vendorPreset(vendor);
        patch({
            vendor,
            api: preset.api,
            baseURL: preset.baseURL,
            model: preset.models[0] ?? '',
        });
    };

    const run = async (fn: () => Promise<void>) => {
        setBusy(true);
        setError(undefined);
        try {
            await fn();
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            setBusy(false);
        }
    };

    const save = () =>
        run(async () => {
            if (!aiBridge) return;
            const next = await aiBridge.saveModel(draft);
            setAiSettings(next);
            const saved =
                next.models.find((m) => m.id === draft.id) ??
                next.models[next.models.length - 1];
            if (saved) select(saved);
        });

    const remove = () =>
        run(async () => {
            if (!aiBridge || !selected) return;
            const next = await aiBridge.deleteModel(selected.id);
            setAiSettings(next);
            select(next.models[0] ?? null);
        });

    const makeDefault = () =>
        run(async () => {
            if (!aiBridge || !selected) return;
            setAiSettings(await aiBridge.setDefaultModel(selected.id));
        });

    const testConnection = () =>
        run(async () => {
            if (!aiBridge) return;
            setTest(await aiBridge.testModel(draft));
        });

    const preset = vendorPreset(draft.vendor);
    const canSave =
        !!draft.baseURL.trim() &&
        !!draft.model.trim() &&
        (!!draft.apiKey?.trim() || !!selected?.hasKey);

    return (
        <Dialog
            open={dialogOpen}
            onOpenChange={(open) => !open && !busy && closeAiSettingsDialog()}
        >
            <DialogContent className="max-w-3xl" showClose>
                <DialogHeader>
                    <DialogTitle>AI 设置</DialogTitle>
                    <DialogDescription>
                        模型和 API Key
                        只保存在本机（系统加密），不会写进项目文件，也不会随项目共享。
                    </DialogDescription>
                </DialogHeader>

                {runtime && !runtime.available ? (
                    <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
                        <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />
                        <span>
                            AI 运行环境不可用：{runtime.reason}
                            。安装包会自带运行环境；开发环境请先执行 npm run
                            prepare:ai-runtime。
                        </span>
                    </div>
                ) : null}

                <Tabs defaultValue="models" className="flex flex-col gap-2">
                    <TabsList className="self-start">
                        <TabsTrigger value="models">模型</TabsTrigger>
                        <TabsTrigger value="skills">Skill 与规范</TabsTrigger>
                        {aiBridge?.market ? (
                            <TabsTrigger value="market">Skill 市场</TabsTrigger>
                        ) : null}
                        {aiBridge?.plugins ? (
                            <TabsTrigger value="plugins">插件市场</TabsTrigger>
                        ) : null}
                        <TabsTrigger value="agents">外部 Agent</TabsTrigger>
                    </TabsList>
                    <TabsContent value="skills">
                        <AiSkillsPanel />
                    </TabsContent>
                    <TabsContent value="market">
                        <AiSkillsPanel market />
                    </TabsContent>
                    {aiBridge?.plugins ? (
                        <TabsContent value="plugins">
                            <AiPluginsPanel plugins={aiBridge.plugins} />
                        </TabsContent>
                    ) : null}
                    <TabsContent value="agents">
                        <AiAgentsPanel />
                    </TabsContent>
                    <TabsContent value="models">
                        <div className="grid grid-cols-[200px_1fr] gap-4">
                            <div className="flex flex-col gap-1">
                                {models.map((model) => (
                                    <button
                                        key={model.id}
                                        type="button"
                                        onClick={() => select(model)}
                                        className={cn(
                                            'flex items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent',
                                            model.id === selectedId &&
                                                'bg-accent'
                                        )}
                                    >
                                        <span className="truncate">
                                            {model.name}
                                        </span>
                                        {settings?.defaultModelId ===
                                        model.id ? (
                                            <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                                                默认
                                            </span>
                                        ) : null}
                                    </button>
                                ))}
                                <Button
                                    type="button"
                                    variant="ghost"
                                    className="justify-start gap-1.5 px-2 text-sm"
                                    onClick={() => select(null)}
                                >
                                    <Plus className="size-4" />
                                    添加模型
                                </Button>
                            </div>

                            <div className="flex flex-col gap-3">
                                <div className="grid grid-cols-2 gap-3">
                                    <div className="flex flex-col gap-1.5">
                                        <Label>厂商</Label>
                                        <Select
                                            value={draft.vendor}
                                            onValueChange={(v) =>
                                                changeVendor(v as AiVendor)
                                            }
                                        >
                                            <SelectTrigger>
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                {AI_VENDOR_PRESETS.map((p) => (
                                                    <SelectItem
                                                        key={p.vendor}
                                                        value={p.vendor}
                                                    >
                                                        {p.label}
                                                    </SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                    </div>
                                    <div className="flex flex-col gap-1.5">
                                        <Label htmlFor="ai-model-name">
                                            显示名称
                                        </Label>
                                        <Input
                                            id="ai-model-name"
                                            placeholder={`${preset.label} · ${draft.model || '模型名'}`}
                                            value={draft.name}
                                            onChange={(e) =>
                                                patch({ name: e.target.value })
                                            }
                                        />
                                    </div>
                                </div>
                                <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3">
                                    <div className="flex flex-col gap-1.5">
                                        <Label>接口协议</Label>
                                        <Select
                                            value={draft.api}
                                            onValueChange={(v) =>
                                                patch({ api: v as AiApi })
                                            }
                                        >
                                            <SelectTrigger>
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                {(
                                                    Object.keys(
                                                        AI_API_LABELS
                                                    ) as AiApi[]
                                                ).map((api) => (
                                                    <SelectItem
                                                        key={api}
                                                        value={api}
                                                    >
                                                        {AI_API_LABELS[api]}
                                                    </SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                    </div>
                                    <div className="flex flex-col gap-1.5">
                                        <Label htmlFor="ai-base-url">
                                            接口地址
                                        </Label>
                                        <Input
                                            id="ai-base-url"
                                            placeholder={
                                                preset.baseURLHint ??
                                                'https://your-gateway/v1'
                                            }
                                            value={draft.baseURL}
                                            onChange={(e) =>
                                                patch({
                                                    baseURL: e.target.value,
                                                })
                                            }
                                        />
                                    </div>
                                </div>
                                <div className="grid grid-cols-2 gap-3">
                                    <div className="flex flex-col gap-1.5">
                                        <Label htmlFor="ai-model">模型名</Label>
                                        <Input
                                            id="ai-model"
                                            list="ai-model-suggestions"
                                            placeholder={preset.modelHint}
                                            value={draft.model}
                                            onChange={(e) =>
                                                patch({ model: e.target.value })
                                            }
                                        />
                                        <datalist id="ai-model-suggestions">
                                            {preset.models.map((m) => (
                                                <option key={m} value={m} />
                                            ))}
                                        </datalist>
                                    </div>
                                    <div className="flex flex-col gap-1.5">
                                        <Label htmlFor="ai-context">
                                            上下文长度（token）
                                        </Label>
                                        <Input
                                            id="ai-context"
                                            type="number"
                                            min={4096}
                                            value={
                                                draft.contextWindow ?? 128000
                                            }
                                            onChange={(e) =>
                                                patch({
                                                    contextWindow: Number(
                                                        e.target.value
                                                    ),
                                                })
                                            }
                                        />
                                    </div>
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    <Label htmlFor="ai-key">API Key</Label>
                                    <Input
                                        id="ai-key"
                                        type="password"
                                        autoComplete="off"
                                        placeholder={
                                            selected?.hasKey
                                                ? '已保存，留空表示不修改'
                                                : preset.keyHint
                                        }
                                        value={draft.apiKey ?? ''}
                                        onChange={(e) =>
                                            patch({ apiKey: e.target.value })
                                        }
                                    />
                                </div>
                                <label className="flex items-center gap-2 text-sm">
                                    <Checkbox
                                        checked={!!draft.supportsImages}
                                        onCheckedChange={(v) =>
                                            patch({
                                                supportsImages: v === true,
                                            })
                                        }
                                    />
                                    支持图片输入（不确定时先测试；不支持的模型会拒绝带图片的消息）
                                </label>

                                {test ? (
                                    <div
                                        className={cn(
                                            'flex items-start gap-2 rounded-md px-3 py-2 text-sm',
                                            test.ok
                                                ? 'bg-green-500/10 text-green-700 dark:text-green-400'
                                                : 'bg-destructive/10 text-destructive'
                                        )}
                                    >
                                        {test.ok ? (
                                            <CircleCheck className="mt-0.5 size-4 shrink-0" />
                                        ) : (
                                            <CircleAlert className="mt-0.5 size-4 shrink-0" />
                                        )}
                                        <span className="break-all">
                                            {test.ok
                                                ? `连接正常 · ${test.ms} ms`
                                                : test.error}
                                        </span>
                                    </div>
                                ) : null}
                                {error ? (
                                    <div className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
                                        {error}
                                    </div>
                                ) : null}

                                <div className="flex flex-wrap items-center gap-2">
                                    <Button
                                        type="button"
                                        variant="outline"
                                        disabled={busy}
                                        onClick={testConnection}
                                    >
                                        测试连接
                                    </Button>
                                    <Button
                                        type="button"
                                        disabled={busy || !canSave}
                                        onClick={save}
                                    >
                                        {selected ? '保存' : '添加'}
                                    </Button>
                                    {selected &&
                                    settings?.defaultModelId !== selected.id ? (
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            disabled={busy}
                                            onClick={makeDefault}
                                            className="gap-1"
                                        >
                                            <Star className="size-4" />
                                            设为默认
                                        </Button>
                                    ) : null}
                                    {selected ? (
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            disabled={busy}
                                            onClick={remove}
                                            className="ml-auto text-destructive"
                                        >
                                            删除
                                        </Button>
                                    ) : null}
                                </div>
                            </div>
                        </div>
                    </TabsContent>
                </Tabs>
            </DialogContent>
        </Dialog>
    );
};
