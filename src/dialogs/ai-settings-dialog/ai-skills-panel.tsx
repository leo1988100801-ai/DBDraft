import React, { useCallback, useEffect, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
    CircleAlert,
    Copy,
    Eye,
    FileArchive,
    FileText,
    FolderOpen,
    Pencil,
    Plus,
    Store,
    Trash2,
} from 'lucide-react';
import { AiSkillMarket } from './ai-skill-market';
import { Button } from '@/components/button/button';
import { Checkbox } from '@/components/checkbox/checkbox';
import { Input } from '@/components/input/input';
import { Label } from '@/components/label/label';
import { Textarea } from '@/components/textarea/textarea';
import { cn } from '@/lib/utils';
import type {
    AiSkillImportPreview,
    AiSkillList,
    AiSkillsBridge,
} from '@/lib/ai/ai-bridge';
import { aiBridge } from '@/lib/ai/ai-settings-store';
import {
    composeSkillContent,
    databasesLabel,
    errorText,
    parseSkillContent,
    SKILL_DATABASES,
    SKILL_NAME_RE,
    type SkillDraft,
} from '@/lib/ai/skill-format';
import { saveProjectSkill } from '@/lib/ai/project-skills';
import {
    updateProjectAi,
    useProject,
} from '@/lib/desktop/project/project-store';

type Source = 'builtin' | 'global' | 'project';

const SOURCE_LABEL: Record<Source, string> = {
    builtin: '内置',
    global: '本机',
    project: '项目',
};

interface Row {
    name: string;
    description: string;
    databases: string[] | null;
    source: Source;
    files: string[];
    error?: string;
    overriddenBy?: Source;
}

type View =
    | { mode: 'list' }
    | {
          mode: 'edit';
          scope: 'global' | 'project';
          originalName?: string;
          draft: SkillDraft;
          readOnly?: boolean;
      }
    | { mode: 'import'; preview: AiSkillImportPreview; content: string }
    | { mode: 'market' };

const emptyDraft = (): SkillDraft => ({
    name: '',
    description: '',
    databases: [],
    body: '# 规范标题\n\n- 写下团队的约定，助手设计表时会遵守。\n',
});

/** Built-in skills take their databases from their folder, not frontmatter. */
const draftOf = (skill: { content: string; databases: string[] | null }) => {
    const draft = parseSkillContent(skill.content);
    return draft.databases.length || !skill.databases
        ? draft
        : { ...draft, databases: skill.databases };
};

export const AiSkillsPanel: React.FC = () => {
    const skillsBridge: AiSkillsBridge | undefined = aiBridge?.skills;
    const marketBridge = aiBridge?.market;
    const project = useProject();
    const ai = project?.project.ai;
    const projectSkills = useMemo(() => ai?.skills ?? [], [ai?.skills]);
    const disabled = new Set(ai?.disabledSkills ?? []);
    const databaseType = project?.project.diagram.databaseType;
    const [list, setList] = useState<AiSkillList>({ builtin: [], global: [] });
    const [view, setView] = useState<View>({ mode: 'list' });
    const [error, setError] = useState<string>();
    const [message, setMessage] = useState<string>();

    const refresh = useCallback(async () => {
        if (!skillsBridge) return;
        try {
            setList(await skillsBridge.list());
        } catch (e) {
            setError(errorText(e));
        }
    }, [skillsBridge]);

    useEffect(() => {
        refresh();
    }, [refresh]);

    const rows = useMemo<Row[]>(() => {
        const projectRows: Row[] = projectSkills.map((s) => {
            const draft = parseSkillContent(s.content);
            return {
                name: s.name,
                description: draft.description,
                databases: draft.databases.length ? draft.databases : null,
                source: 'project',
                files: [],
            };
        });
        const projectNames = new Set(projectRows.map((r) => r.name));
        const globalNames = new Set(list.global.map((s) => s.name));
        return [
            ...projectRows,
            ...list.global.map<Row>((s) => ({
                ...s,
                overriddenBy: projectNames.has(s.name) ? 'project' : undefined,
            })),
            ...list.builtin.map<Row>((s) => ({
                ...s,
                overriddenBy: projectNames.has(s.name)
                    ? 'project'
                    : globalNames.has(s.name)
                      ? 'global'
                      : undefined,
            })),
        ];
    }, [list, projectSkills]);

    const run = async (fn: () => Promise<void>) => {
        setError(undefined);
        setMessage(undefined);
        try {
            await fn();
        } catch (e) {
            setError(errorText(e));
        }
    };

    const setEnabled = (name: string, enabled: boolean) => {
        const next = new Set(ai?.disabledSkills ?? []);
        if (enabled) next.delete(name);
        else next.add(name);
        updateProjectAi({
            disabledSkills: next.size ? [...next] : undefined,
        });
    };

    const open = (row: Row) =>
        run(async () => {
            if (row.source === 'project') {
                const skill = projectSkills.find((s) => s.name === row.name);
                if (!skill) return;
                setView({
                    mode: 'edit',
                    scope: 'project',
                    originalName: row.name,
                    draft: parseSkillContent(skill.content),
                });
                return;
            }
            if (!skillsBridge) return;
            const skill = await skillsBridge.read(row.source, row.name);
            setView({
                mode: 'edit',
                scope: 'global',
                originalName: row.source === 'global' ? row.name : undefined,
                draft: draftOf(skill),
                readOnly: row.source === 'builtin',
            });
        });

    const copyBuiltin = (row: Row) =>
        run(async () => {
            if (!skillsBridge) return;
            const skill = await skillsBridge.read('builtin', row.name);
            setView({
                mode: 'edit',
                scope: project ? 'project' : 'global',
                draft: draftOf(skill),
            });
            setMessage(
                '保持同名即可覆盖内置规范；升级 DBDraft 不会改动你的副本。'
            );
        });

    const remove = (row: Row) =>
        run(async () => {
            if (row.source === 'project') {
                updateProjectAi({
                    skills: projectSkills.filter((s) => s.name !== row.name),
                });
            } else if (row.source === 'global' && skillsBridge) {
                setList(await skillsBridge.remove(row.name));
            }
        });

    const startImport = (kind: 'folder' | 'file' | 'zip') =>
        run(async () => {
            if (!skillsBridge) return;
            const preview = await skillsBridge.pickImport(kind);
            if (preview) {
                setView({ mode: 'import', preview, content: preview.content });
            }
        });

    if (!skillsBridge) {
        return (
            <div className="text-sm text-muted-foreground">
                只有桌面版支持 Skill 管理
            </div>
        );
    }

    const notice = (
        <>
            {error ? (
                <div className="flex items-start gap-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
                    <CircleAlert className="mt-0.5 size-4 shrink-0" />
                    <span className="break-all">{error}</span>
                </div>
            ) : null}
            {message ? (
                <div className="text-xs text-muted-foreground">{message}</div>
            ) : null}
        </>
    );

    if (view.mode === 'edit') {
        return (
            <SkillEditor
                view={view}
                hasProject={!!project}
                notice={notice}
                onCancel={() => {
                    setView({ mode: 'list' });
                    setMessage(undefined);
                    setError(undefined);
                }}
                onCopy={() =>
                    setView({
                        ...view,
                        readOnly: false,
                        scope: project ? 'project' : 'global',
                    })
                }
                onSave={(draft, scope) =>
                    run(async () => {
                        const content = composeSkillContent(draft);
                        const check = await skillsBridge.validate(content);
                        if (!check.ok) throw new Error(check.error);
                        if (scope === 'project') {
                            saveProjectSkill(
                                content,
                                check.meta.name,
                                view.scope === 'project'
                                    ? view.originalName
                                    : undefined
                            );
                        } else {
                            if (
                                check.meta.name !== view.originalName &&
                                list.global.some(
                                    (s) => s.name === check.meta.name
                                )
                            ) {
                                throw new Error(
                                    `本机已有同名 Skill：${check.meta.name}`
                                );
                            }
                            setList(
                                await skillsBridge.save({
                                    content,
                                    originalName:
                                        view.scope === 'global'
                                            ? view.originalName
                                            : undefined,
                                })
                            );
                        }
                        setView({ mode: 'list' });
                        setMessage('已保存，下一条消息起生效');
                    })
                }
            />
        );
    }

    if (view.mode === 'market' && marketBridge) {
        return (
            <AiSkillMarket
                market={marketBridge}
                projectSkillNames={projectSkills.map((s) => s.name)}
                notice={notice}
                onBack={() => {
                    setMessage(undefined);
                    setError(undefined);
                    void refresh();
                    setView({ mode: 'list' });
                }}
                onInstall={(source, name) =>
                    run(async () => {
                        const preview = await marketBridge.prepareInstall(
                            source,
                            name
                        );
                        setView({
                            mode: 'import',
                            preview,
                            content: preview.content,
                        });
                    })
                }
            />
        );
    }

    if (view.mode === 'import') {
        return (
            <SkillImport
                view={view}
                hasProject={!!project}
                notice={notice}
                onChange={(content) => setView({ ...view, content })}
                onCancel={() => {
                    if (view.preview.market && marketBridge) {
                        void marketBridge.cancelInstall(view.preview.token);
                        setView({ mode: 'market' });
                    } else {
                        void skillsBridge.cancelImport(view.preview.token);
                        setView({ mode: 'list' });
                    }
                }}
                onConfirm={(scope) =>
                    run(async () => {
                        const check = await skillsBridge.validate(view.content);
                        if (!check.ok) throw new Error(check.error);
                        const fromMarket =
                            !!view.preview.market && !!marketBridge;
                        if (scope === 'project') {
                            saveProjectSkill(view.content, check.meta.name);
                            await (fromMarket
                                ? marketBridge.cancelInstall(view.preview.token)
                                : skillsBridge.cancelImport(
                                      view.preview.token
                                  ));
                        } else {
                            const request = {
                                token: view.preview.token,
                                content: view.content,
                            };
                            setList(
                                await (fromMarket
                                    ? marketBridge.confirmInstall(request)
                                    : skillsBridge.confirmImport(request))
                            );
                        }
                        setView({ mode: fromMarket ? 'market' : 'list' });
                        setMessage(
                            `已${fromMarket ? '安装' : '导入'} ${check.meta.name}，下一条消息起生效`
                        );
                    })
                }
            />
        );
    }

    return (
        <div className="flex flex-col gap-3">
            <div className="text-xs text-muted-foreground">
                Skill
                是助手按需加载的设计规范。同名时项目级优先，其次本机，最后内置。本机
                Skill 保存在这台电脑上，所有项目可用；项目级 Skill 存进
                .dbm，随项目共享给同事。
            </div>
            <div className="flex flex-wrap gap-2">
                <Button
                    size="sm"
                    className="gap-1"
                    onClick={() =>
                        setView({
                            mode: 'edit',
                            scope: project ? 'project' : 'global',
                            draft: emptyDraft(),
                        })
                    }
                >
                    <Plus className="size-4" />
                    新建
                </Button>
                <Button
                    size="sm"
                    variant="outline"
                    className="gap-1"
                    onClick={() => startImport('folder')}
                >
                    <FolderOpen className="size-4" />
                    导入文件夹
                </Button>
                <Button
                    size="sm"
                    variant="outline"
                    className="gap-1"
                    onClick={() => startImport('file')}
                >
                    <FileText className="size-4" />
                    导入 .md
                </Button>
                <Button
                    size="sm"
                    variant="outline"
                    className="gap-1"
                    onClick={() => startImport('zip')}
                >
                    <FileArchive className="size-4" />
                    导入压缩包
                </Button>
                {marketBridge ? (
                    <Button
                        size="sm"
                        variant="outline"
                        className="gap-1"
                        onClick={() => {
                            setMessage(undefined);
                            setView({ mode: 'market' });
                        }}
                    >
                        <Store className="size-4" />
                        Skill 市场
                    </Button>
                ) : null}
            </div>
            {notice}
            <div className="flex max-h-[26rem] flex-col gap-1 overflow-y-auto">
                {rows.map((row) => {
                    const mismatch =
                        !!databaseType &&
                        !!row.databases &&
                        !row.databases.includes(databaseType);
                    const enabled = !disabled.has(row.name);
                    return (
                        <div
                            key={`${row.source}:${row.name}`}
                            className={cn(
                                'group flex items-start gap-2 rounded-md border px-2.5 py-2 text-sm',
                                (row.overriddenBy || mismatch) && 'opacity-60'
                            )}
                        >
                            {project && !row.overriddenBy ? (
                                <Checkbox
                                    className="mt-0.5"
                                    title="本项目启用"
                                    checked={enabled}
                                    onCheckedChange={(v) =>
                                        setEnabled(row.name, v === true)
                                    }
                                />
                            ) : (
                                <span className="w-4 shrink-0" />
                            )}
                            <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-mono text-[13px]">
                                        {row.name}
                                    </span>
                                    <span className="rounded bg-muted px-1.5 text-[11px] text-muted-foreground">
                                        {SOURCE_LABEL[row.source]}
                                    </span>
                                    <span className="text-[11px] text-muted-foreground">
                                        {databasesLabel(row.databases)}
                                    </span>
                                    {row.overriddenBy ? (
                                        <span className="text-[11px] text-amber-600">
                                            已被{SOURCE_LABEL[row.overriddenBy]}
                                            同名 Skill 覆盖
                                        </span>
                                    ) : mismatch ? (
                                        <span className="text-[11px] text-muted-foreground">
                                            不适用于当前数据库
                                        </span>
                                    ) : null}
                                    {row.files.length ? (
                                        <span className="text-[11px] text-muted-foreground">
                                            附 {row.files.length} 个参考文件
                                        </span>
                                    ) : null}
                                </div>
                                <div className="text-xs text-muted-foreground">
                                    {row.error ?? row.description}
                                </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5 opacity-0 group-hover:opacity-100">
                                <button
                                    type="button"
                                    title={
                                        row.source === 'builtin'
                                            ? '查看'
                                            : '编辑'
                                    }
                                    className="text-muted-foreground hover:text-foreground"
                                    onClick={() => open(row)}
                                >
                                    {row.source === 'builtin' ? (
                                        <Eye className="size-4" />
                                    ) : (
                                        <Pencil className="size-4" />
                                    )}
                                </button>
                                {row.source === 'builtin' ? (
                                    <button
                                        type="button"
                                        title="复制为自定义"
                                        className="text-muted-foreground hover:text-foreground"
                                        onClick={() => copyBuiltin(row)}
                                    >
                                        <Copy className="size-4" />
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        title="删除"
                                        className="text-muted-foreground hover:text-destructive"
                                        onClick={() => remove(row)}
                                    >
                                        <Trash2 className="size-4" />
                                    </button>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>
            {project ? null : (
                <div className="text-xs text-muted-foreground">
                    打开项目后可以管理项目级 Skill 和按项目启用、停用。
                </div>
            )}
        </div>
    );
};

const ScopePicker: React.FC<{
    value: 'global' | 'project';
    hasProject: boolean;
    onChange: (scope: 'global' | 'project') => void;
}> = ({ value, hasProject, onChange }) => (
    <div className="flex items-center gap-3 text-sm">
        <span className="text-muted-foreground">保存到</span>
        {(
            [
                ['project', '本项目（存进 .dbm，随项目共享）'],
                ['global', '本机（所有项目可用）'],
            ] as const
        ).map(([scope, label]) => (
            <label
                key={scope}
                className={cn(
                    'flex items-center gap-1.5',
                    scope === 'project' && !hasProject && 'opacity-50'
                )}
            >
                <input
                    type="radio"
                    checked={value === scope}
                    disabled={scope === 'project' && !hasProject}
                    onChange={() => onChange(scope)}
                />
                {label}
            </label>
        ))}
    </div>
);

const Preview: React.FC<{ text: string }> = ({ text }) => (
    <div className="max-h-[22rem] min-h-64 overflow-y-auto break-words rounded-md border px-3 py-2 text-sm [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_h1]:mb-2 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:mb-1 [&_h2]:mt-3 [&_h2]:font-semibold [&_h3]:mt-2 [&_h3]:font-medium [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-1 [&_pre]:overflow-auto [&_pre]:bg-muted [&_pre]:p-2 [&_pre]:text-xs [&_td]:border [&_td]:px-1.5 [&_th]:border [&_th]:px-1.5 [&_ul]:list-disc [&_ul]:pl-5">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
    </div>
);

const SkillEditor: React.FC<{
    view: Extract<View, { mode: 'edit' }>;
    hasProject: boolean;
    notice: React.ReactNode;
    onCancel: () => void;
    onCopy: () => void;
    onSave: (draft: SkillDraft, scope: 'global' | 'project') => void;
}> = ({ view, hasProject, notice, onCancel, onCopy, onSave }) => {
    const [draft, setDraft] = useState(view.draft);
    const [scope, setScope] = useState(view.scope);
    const isNew = !view.originalName;
    const readOnly = !!view.readOnly;
    const nameOk = SKILL_NAME_RE.test(draft.name);
    const patch = (value: Partial<SkillDraft>) =>
        setDraft((d) => ({ ...d, ...value }));
    const toggleDb = (id: string, on: boolean) =>
        patch({
            databases: on
                ? [...draft.databases, id]
                : draft.databases.filter((d) => d !== id),
        });

    return (
        <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                    <Label>名称</Label>
                    <Input
                        value={draft.name}
                        disabled={readOnly}
                        placeholder="team-naming"
                        className="font-mono"
                        onChange={(e) =>
                            patch({ name: e.target.value.toLowerCase() })
                        }
                    />
                    {!readOnly && draft.name && !nameOk ? (
                        <span className="text-xs text-destructive">
                            只能用小写字母、数字和短横线
                        </span>
                    ) : null}
                </div>
                <div className="flex flex-col gap-1.5">
                    <Label>用途说明（助手据此决定何时加载）</Label>
                    <Input
                        value={draft.description}
                        disabled={readOnly}
                        placeholder="团队命名和字段约定。设计或审查表时加载。"
                        onChange={(e) => patch({ description: e.target.value })}
                    />
                </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <span className="text-muted-foreground">
                    适用数据库（都不选表示全部）
                </span>
                {SKILL_DATABASES.map((db) => (
                    <label key={db.id} className="flex items-center gap-1">
                        <Checkbox
                            disabled={readOnly}
                            checked={draft.databases.includes(db.id)}
                            onCheckedChange={(v) => toggleDb(db.id, v === true)}
                        />
                        {db.label}
                    </label>
                ))}
            </div>
            <div className="grid grid-cols-2 gap-3">
                <Textarea
                    value={draft.body}
                    readOnly={readOnly}
                    className="max-h-[22rem] min-h-64 font-mono text-xs"
                    onChange={(e) => patch({ body: e.target.value })}
                />
                <Preview text={draft.body} />
            </div>
            {!readOnly && isNew ? (
                <ScopePicker
                    value={scope}
                    hasProject={hasProject}
                    onChange={setScope}
                />
            ) : null}
            {notice}
            <div className="flex items-center gap-2">
                {readOnly ? (
                    <Button size="sm" className="gap-1" onClick={onCopy}>
                        <Copy className="size-4" />
                        复制为自定义
                    </Button>
                ) : (
                    <Button
                        size="sm"
                        disabled={!nameOk || !draft.description.trim()}
                        onClick={() => onSave(draft, scope)}
                    >
                        保存
                    </Button>
                )}
                <Button size="sm" variant="ghost" onClick={onCancel}>
                    {readOnly ? '返回' : '取消'}
                </Button>
            </div>
        </div>
    );
};

const SkillImport: React.FC<{
    view: Extract<View, { mode: 'import' }>;
    hasProject: boolean;
    notice: React.ReactNode;
    onChange: (content: string) => void;
    onCancel: () => void;
    onConfirm: (scope: 'global' | 'project') => void;
}> = ({ view, hasProject, notice, onChange, onCancel, onConfirm }) => {
    const { preview } = view;
    const [scope, setScope] = useState<'global' | 'project'>('global');
    const meta = preview.meta;
    return (
        <div className="flex flex-col gap-3">
            <div className="text-sm">
                <span className="text-muted-foreground">
                    {preview.market ? '安装预览：' : '导入预览：'}
                </span>
                {preview.source}
                {preview.market ? (
                    <span className="ml-2 text-xs text-muted-foreground">
                        v{preview.market.version}
                    </span>
                ) : null}
                {meta ? (
                    <>
                        <span className="ml-2 font-mono">{meta.name}</span>
                        <span className="ml-2 text-xs text-muted-foreground">
                            {databasesLabel(meta.databases)}
                        </span>
                    </>
                ) : null}
            </div>
            {preview.market && !preview.market.official ? (
                <div className="rounded-md bg-amber-500/10 px-3 py-2 text-sm text-amber-700">
                    来自第三方来源，内容未经 DBDraft 审核，请看完全文再安装。
                </div>
            ) : null}
            {preview.error ? (
                <div className="rounded-md bg-amber-500/10 px-3 py-2 text-sm text-amber-700">
                    {preview.error}。可以在下面直接修改后再导入。
                </div>
            ) : null}
            {preview.conflicts.length ? (
                <div className="rounded-md bg-amber-500/10 px-3 py-2 text-sm text-amber-700">
                    {preview.conflicts.includes('global')
                        ? '本机已有同名 Skill，导入到本机会覆盖它。'
                        : ''}
                    {preview.conflicts.includes('builtin')
                        ? '与内置 Skill 同名，导入后优先使用这个。'
                        : ''}
                </div>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
                <Textarea
                    value={view.content}
                    className="max-h-[22rem] min-h-64 font-mono text-xs"
                    onChange={(e) => onChange(e.target.value)}
                />
                <Preview text={parseSkillContent(view.content).body} />
            </div>
            {preview.files.length || preview.skipped.length ? (
                <div className="text-xs text-muted-foreground">
                    {preview.files.length
                        ? `附带参考文件：${preview.files.map((f) => f.path).join('、')}`
                        : ''}
                    {preview.skipped.length
                        ? `；已跳过非文本文件：${preview.skipped.join('、')}`
                        : ''}
                    {preview.files.length && scope === 'project'
                        ? '。项目级只保存 SKILL.md，参考文件不会存进 .dbm。'
                        : ''}
                </div>
            ) : null}
            <ScopePicker
                value={scope}
                hasProject={hasProject}
                onChange={setScope}
            />
            {notice}
            <div className="flex items-center gap-2">
                <Button size="sm" onClick={() => onConfirm(scope)}>
                    {preview.market ? '确认安装' : '确认导入'}
                </Button>
                <Button size="sm" variant="ghost" onClick={onCancel}>
                    取消
                </Button>
            </div>
        </div>
    );
};
