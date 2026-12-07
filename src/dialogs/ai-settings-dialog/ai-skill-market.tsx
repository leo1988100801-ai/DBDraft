import React, { useCallback, useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowLeft, RefreshCw, Search, Trash2 } from 'lucide-react';
import { Button } from '@/components/button/button';
import { Input } from '@/components/input/input';
import type {
    AiMarketBridge,
    AiMarketSkill,
    AiMarketSource,
} from '@/lib/ai/ai-bridge';
import {
    databasesLabel,
    errorText,
    parseSkillContent,
} from '@/lib/ai/skill-format';

const statusOf = (skill: AiMarketSkill, inProject: boolean) => {
    if (skill.installedVersion) {
        return skill.installedVersion === skill.version
            ? {
                  label: `本机已安装 v${skill.installedVersion}`,
                  action: '重新安装',
              }
            : {
                  label: `本机为 v${skill.installedVersion}`,
                  action: `更新到 v${skill.version}`,
              };
    }
    if (skill.globalConflict) {
        return { label: '本机已有同名 Skill', action: '安装' };
    }
    if (inProject) return { label: '本项目已有同名 Skill', action: '安装' };
    return { label: '', action: '安装' };
};

export const AiSkillMarket: React.FC<{
    market: AiMarketBridge;
    projectSkillNames: string[];
    notice: React.ReactNode;
    onBack: () => void;
    onInstall: (source: string, name: string) => void;
}> = ({ market, projectSkillNames, notice, onBack, onInstall }) => {
    const [sources, setSources] = useState<AiMarketSource[]>([]);
    const [skills, setSkills] = useState<AiMarketSkill[]>([]);
    const [source, setSource] = useState('');
    const [query, setQuery] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string>();
    const [preview, setPreview] = useState<{
        skill: AiMarketSkill;
        text?: string;
        error?: string;
    }>();
    const [manage, setManage] = useState(false);
    const [newSource, setNewSource] = useState('');

    const load = useCallback(
        async (refresh = false) => {
            setLoading(true);
            setError(undefined);
            try {
                const result = await market.search({
                    query,
                    source: source || undefined,
                    refresh,
                });
                setSources(result.sources);
                setSkills(result.skills);
            } catch (e) {
                setError(errorText(e));
            } finally {
                setLoading(false);
            }
        },
        [market, query, source]
    );

    useEffect(() => {
        const timer = setTimeout(() => void load(), 250);
        return () => clearTimeout(timer);
    }, [load]);

    const openPreview = async (skill: AiMarketSkill) => {
        setPreview({ skill });
        try {
            const text = await market.read(skill.source, skill.name);
            setPreview({ skill, text });
        } catch (e) {
            setPreview({ skill, error: errorText(e) });
        }
    };

    const addSource = async () => {
        setError(undefined);
        try {
            setSources(await market.addSource(newSource));
            setNewSource('');
            await load();
        } catch (e) {
            setError(errorText(e));
        }
    };

    if (preview) {
        const { skill } = preview;
        return (
            <div className="flex flex-col gap-3">
                <div className="flex items-center gap-2 text-sm">
                    <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 gap-1 px-2"
                        onClick={() => setPreview(undefined)}
                    >
                        <ArrowLeft className="size-4" />
                        返回
                    </Button>
                    <span className="font-medium">{skill.title}</span>
                    <span className="font-mono text-xs text-muted-foreground">
                        {skill.name} · v{skill.version}
                    </span>
                </div>
                <div className="max-h-96 min-h-64 overflow-y-auto break-words rounded-md border px-3 py-2 text-sm [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_h1]:mb-2 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:mb-1 [&_h2]:mt-3 [&_h2]:font-semibold [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-1 [&_td]:border [&_td]:px-1.5 [&_th]:border [&_th]:px-1.5 [&_ul]:list-disc [&_ul]:pl-5">
                    {preview.error ? (
                        <span className="text-destructive">
                            {preview.error}
                        </span>
                    ) : preview.text === undefined ? (
                        <span className="text-muted-foreground">加载中…</span>
                    ) : (
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>
                            {parseSkillContent(preview.text).body}
                        </ReactMarkdown>
                    )}
                </div>
                <div>
                    <Button
                        size="sm"
                        onClick={() => onInstall(skill.source, skill.name)}
                    >
                        {
                            statusOf(
                                skill,
                                projectSkillNames.includes(skill.name)
                            ).action
                        }
                    </Button>
                </div>
            </div>
        );
    }

    return (
        <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
                <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 gap-1 px-2"
                    onClick={onBack}
                >
                    <ArrowLeft className="size-4" />
                    返回
                </Button>
                <span className="font-medium">Skill 市场</span>
                <span className="text-xs text-muted-foreground">
                    只包含文本规范，安装前可以预览和修改
                </span>
            </div>
            <div className="flex items-center gap-2">
                <select
                    className="h-8 rounded-md border bg-background px-2 text-xs"
                    value={source}
                    onChange={(e) => setSource(e.target.value)}
                >
                    <option value="">全部来源</option>
                    {sources.map((s) => (
                        <option key={s.url} value={s.url}>
                            {s.title}
                        </option>
                    ))}
                </select>
                <div className="relative flex-1">
                    <Search className="absolute left-2 top-2 size-4 text-muted-foreground" />
                    <Input
                        className="h-8 pl-8 text-xs"
                        placeholder="搜索名称、说明或标签"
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
                <Button
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs"
                    onClick={() => setManage(!manage)}
                >
                    管理来源
                </Button>
            </div>

            {manage ? (
                <div className="flex flex-col gap-2 rounded-md border p-2.5 text-xs">
                    {sources.map((s) => (
                        <div key={s.url} className="flex items-center gap-2">
                            <span className="shrink-0 font-medium">
                                {s.title}
                            </span>
                            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
                                {s.url}
                            </span>
                            {s.error ? (
                                <span className="shrink-0 text-destructive">
                                    {s.error}
                                </span>
                            ) : null}
                            {s.official ? (
                                <span className="shrink-0 text-muted-foreground">
                                    官方
                                </span>
                            ) : (
                                <button
                                    type="button"
                                    title="移除来源"
                                    className="shrink-0 text-muted-foreground hover:text-destructive"
                                    onClick={() =>
                                        void market
                                            .removeSource(s.url)
                                            .then(setSources)
                                            .then(() => load())
                                    }
                                >
                                    <Trash2 className="size-3.5" />
                                </button>
                            )}
                        </div>
                    ))}
                    <div className="flex items-center gap-2">
                        <Input
                            className="h-7 text-xs"
                            placeholder="index.json 的 http(s) 地址，或本机文件的完整路径"
                            value={newSource}
                            onChange={(e) => setNewSource(e.target.value)}
                        />
                        <Button
                            size="sm"
                            className="h-7 text-xs"
                            disabled={!newSource.trim()}
                            onClick={() => void addSource()}
                        >
                            添加
                        </Button>
                    </div>
                    <div className="text-amber-700">
                        第三方来源的内容未经 DBDraft 审核。Skill
                        只是文本，不会执行代码，但它会影响助手的设计建议，安装前请预览。
                    </div>
                </div>
            ) : null}

            {error ? (
                <div className="text-sm text-destructive">{error}</div>
            ) : null}
            {notice}
            {sources
                .filter((s) => s.error && (!source || s.url === source))
                .map((s) => (
                    <div key={s.url} className="text-xs text-amber-700">
                        {s.title} 读取失败：{s.error}
                    </div>
                ))}

            <div className="flex max-h-96 flex-col gap-1 overflow-y-auto">
                {skills.length === 0 && !loading ? (
                    <div className="py-6 text-center text-sm text-muted-foreground">
                        没有找到 Skill
                    </div>
                ) : null}
                {skills.map((skill) => {
                    const status = statusOf(
                        skill,
                        projectSkillNames.includes(skill.name)
                    );
                    return (
                        <div
                            key={`${skill.source}:${skill.name}`}
                            className="flex items-start gap-2 rounded-md border px-2.5 py-2 text-sm"
                        >
                            <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-medium">
                                        {skill.title}
                                    </span>
                                    <span className="font-mono text-[12px] text-muted-foreground">
                                        {skill.name}
                                    </span>
                                    <span className="rounded bg-muted px-1.5 text-[11px] text-muted-foreground">
                                        {skill.official
                                            ? '官方'
                                            : skill.sourceTitle}
                                    </span>
                                    <span className="text-[11px] text-muted-foreground">
                                        {databasesLabel(skill.databases)} · v
                                        {skill.version}
                                        {skill.files > 1
                                            ? ` · 附 ${skill.files - 1} 个参考文件`
                                            : ''}
                                    </span>
                                    {status.label ? (
                                        <span className="text-[11px] text-green-700">
                                            {status.label}
                                        </span>
                                    ) : null}
                                </div>
                                <div className="text-xs text-muted-foreground">
                                    {skill.description}
                                </div>
                                {skill.tags.length ? (
                                    <div className="mt-1 flex flex-wrap gap-1">
                                        {skill.tags.map((tag) => (
                                            <span
                                                key={tag}
                                                className="rounded-full border px-1.5 text-[10px] text-muted-foreground"
                                            >
                                                {tag}
                                            </span>
                                        ))}
                                    </div>
                                ) : null}
                            </div>
                            <div className="flex shrink-0 gap-1.5">
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-7 text-xs"
                                    onClick={() => void openPreview(skill)}
                                >
                                    查看
                                </Button>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 text-xs"
                                    onClick={() =>
                                        onInstall(skill.source, skill.name)
                                    }
                                >
                                    {status.action}
                                </Button>
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
};
