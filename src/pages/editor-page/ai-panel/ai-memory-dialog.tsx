import React, { useEffect, useState } from 'react';
import { ArrowUpToLine, Pencil, Plus, Trash2 } from 'lucide-react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/dialog/dialog';
import { Button } from '@/components/button/button';
import { Input } from '@/components/input/input';
import { Textarea } from '@/components/textarea/textarea';
import { Checkbox } from '@/components/checkbox/checkbox';
import {
    Tabs,
    TabsContent,
    TabsList,
    TabsTrigger,
} from '@/components/tabs/tabs';
import {
    MAX_AI_MEMORY_LENGTH,
    MAX_AI_RULES_LENGTH,
    type ProjectAiMemory,
} from '@/lib/desktop/project/project-file';
import {
    updateProjectAi,
    useProject,
} from '@/lib/desktop/project/project-store';
import {
    addMemory,
    removeMemory,
    setProjectRules,
    updateMemory,
} from '@/lib/ai/project-memory';
import { MEMORY_BUDGET_CHARS } from '@/lib/ai/memory-consolidation';
import { SchemaMapTab } from './ai-schema-map-tab';

const SOURCE_BADGE: Record<ProjectAiMemory['source'], string> = {
    user: '手动',
    ai: 'AI',
    auto: '自动',
};

const memoryMeta = (memory: ProjectAiMemory) =>
    [
        memory.createdAt.slice(0, 10),
        memory.useCount
            ? `用到 ${memory.useCount} 次，最近 ${memory.lastUsedAt?.slice(0, 10)}`
            : '',
    ]
        .filter(Boolean)
        .join(' · ');

export const AiMemoryDialog: React.FC<{
    open: boolean;
    onOpenChange: (open: boolean) => void;
}> = ({ open, onOpenChange }) => {
    const project = useProject();
    const ai = project?.project.ai;
    const memories = ai?.memories ?? [];
    const archives = [...(ai?.archives ?? [])].reverse();
    const memorySize = memories.reduce((n, m) => n + m.text.length, 0);
    const projectDir = project?.path.replace(/[\\/][^\\/]*$/, '') ?? '';
    const [rules, setRules] = useState('');
    const [newMemory, setNewMemory] = useState('');
    const [editing, setEditing] = useState<{ id: string; text: string }>();
    const [message, setMessage] = useState<string>();

    useEffect(() => {
        if (!open) return;
        setRules(ai?.rules ?? '');
        setNewMemory('');
        setEditing(undefined);
        setMessage(undefined);
        // Only reset when the dialog opens.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const saveRules = () => {
        const masked = setProjectRules(rules);
        setMessage(masked ? '已保存，疑似密钥的内容已打码' : '项目规范已保存');
    };

    const add = (text: string) => {
        const result = addMemory(text, 'user');
        if (!result.ok) {
            setMessage(result.error);
            return false;
        }
        setMessage(result.masked ? '已添加，疑似密钥的内容已打码' : undefined);
        return true;
    };

    const removeArchive = (id: string) =>
        updateProjectAi({
            archives: (ai?.archives ?? []).filter((a) => a.id !== id),
        });

    const saveEdit = () => {
        if (!editing) return;
        updateMemory(editing.id, editing.text);
        setEditing(undefined);
    };

    const rulesChanged = rules !== (ai?.rules ?? '');

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-2xl" showClose>
                <DialogHeader>
                    <DialogTitle>项目规范、记忆与文件</DialogTitle>
                    <DialogDescription>
                        保存在项目文件（.dbm）里，复制或用 git
                        共享项目时会一起带给同事。不要在这里写密码或密钥。
                    </DialogDescription>
                </DialogHeader>

                <Tabs
                    defaultValue="memories"
                    className="flex min-h-[22rem] flex-col"
                >
                    <TabsList className="self-start">
                        <TabsTrigger value="memories">
                            长期记忆（{memories.length}）
                        </TabsTrigger>
                        <TabsTrigger value="archives">
                            历史摘要（{archives.length}）
                        </TabsTrigger>
                        <TabsTrigger value="rules">项目规范</TabsTrigger>
                        <TabsTrigger
                            value="schema-map"
                            data-testid="schema-map-tab"
                        >
                            库表地图
                        </TabsTrigger>
                        <TabsTrigger value="files">文件访问</TabsTrigger>
                    </TabsList>

                    <TabsContent
                        value="memories"
                        className="flex flex-col gap-2"
                    >
                        <label className="flex items-start gap-2 text-sm">
                            <Checkbox
                                className="mt-0.5"
                                checked={ai?.autoMemory !== false}
                                onCheckedChange={(v) =>
                                    updateProjectAi({
                                        autoMemory:
                                            v === true ? undefined : false,
                                    })
                                }
                            />
                            <span>
                                对话结束后自动整理记忆
                                <span className="block text-xs text-muted-foreground">
                                    点“新对话”或闲置 3
                                    分钟后，用当前模型把这段对话整理成历史摘要，并更新长期记忆（新增、合并、移走很久不用的）。每次整理会多调用一次模型。
                                </span>
                            </span>
                        </label>
                        <div className="text-xs text-muted-foreground">
                            每次新对话都会带上长期记忆。约 {memorySize} /{' '}
                            {MEMORY_BUDGET_CHARS}{' '}
                            字，超出后自动整理时会合并或移到历史摘要。
                        </div>
                        <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
                            {memories.length === 0 ? (
                                <div className="py-2 text-sm text-muted-foreground">
                                    还没有长期记忆
                                </div>
                            ) : null}
                            {memories.map((memory) =>
                                editing?.id === memory.id ? (
                                    <div
                                        key={memory.id}
                                        className="flex items-center gap-1.5"
                                    >
                                        <Input
                                            autoFocus
                                            value={editing.text}
                                            maxLength={MAX_AI_MEMORY_LENGTH}
                                            className="h-8 text-sm"
                                            onChange={(e) =>
                                                setEditing({
                                                    id: memory.id,
                                                    text: e.target.value,
                                                })
                                            }
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter')
                                                    saveEdit();
                                            }}
                                        />
                                        <Button
                                            size="sm"
                                            className="h-8"
                                            onClick={saveEdit}
                                        >
                                            保存
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            className="h-8"
                                            onClick={() =>
                                                setEditing(undefined)
                                            }
                                        >
                                            取消
                                        </Button>
                                    </div>
                                ) : (
                                    <div
                                        key={memory.id}
                                        className="group flex items-start gap-2 rounded px-1.5 py-1 text-sm hover:bg-accent"
                                    >
                                        <span className="mt-0.5 w-7 shrink-0 text-[11px] text-muted-foreground">
                                            {SOURCE_BADGE[memory.source]}
                                        </span>
                                        <span className="min-w-0 flex-1 break-words">
                                            {memory.text}
                                            <span className="block text-[11px] text-muted-foreground">
                                                {memoryMeta(memory)}
                                            </span>
                                        </span>
                                        <button
                                            type="button"
                                            title="修改"
                                            className="text-muted-foreground opacity-0 hover:text-foreground group-hover:opacity-100"
                                            onClick={() =>
                                                setEditing({
                                                    id: memory.id,
                                                    text: memory.text,
                                                })
                                            }
                                        >
                                            <Pencil className="size-3.5" />
                                        </button>
                                        <button
                                            type="button"
                                            title="删除"
                                            className="text-muted-foreground opacity-0 hover:text-destructive group-hover:opacity-100"
                                            onClick={() =>
                                                removeMemory(memory.id)
                                            }
                                        >
                                            <Trash2 className="size-3.5" />
                                        </button>
                                    </div>
                                )
                            )}
                        </div>
                        <div className="flex items-center gap-1.5">
                            <Input
                                value={newMemory}
                                maxLength={MAX_AI_MEMORY_LENGTH}
                                className="h-8 text-sm"
                                placeholder="手动添加一条，例如：状态字段统一用 tinyint，注释写明取值"
                                onChange={(e) => setNewMemory(e.target.value)}
                                onKeyDown={(e) => {
                                    if (
                                        e.key === 'Enter' &&
                                        !e.nativeEvent.isComposing &&
                                        add(newMemory)
                                    )
                                        setNewMemory('');
                                }}
                            />
                            <Button
                                size="sm"
                                variant="outline"
                                className="h-8 gap-1"
                                disabled={!newMemory.trim()}
                                onClick={() => {
                                    if (add(newMemory)) setNewMemory('');
                                }}
                            >
                                <Plus className="size-3.5" />
                                添加
                            </Button>
                        </div>
                    </TabsContent>

                    <TabsContent
                        value="archives"
                        className="flex flex-col gap-2"
                    >
                        <div className="text-xs text-muted-foreground">
                            每段对话整理出的摘要：做了什么、决定和原因、放弃的方案。不会每次都发给助手，助手需要时按关键词检索。
                        </div>
                        <div className="flex max-h-80 flex-col gap-2 overflow-y-auto">
                            {archives.length === 0 ? (
                                <div className="py-2 text-sm text-muted-foreground">
                                    还没有历史摘要
                                </div>
                            ) : null}
                            {archives.map((archive) => (
                                <div
                                    key={archive.id}
                                    className="group flex flex-col gap-1 rounded-md border px-2.5 py-2 text-sm"
                                >
                                    <div className="flex items-center gap-2">
                                        <span className="text-xs text-muted-foreground">
                                            {archive.createdAt.slice(0, 10)}
                                        </span>
                                        <span className="font-medium">
                                            {archive.title}
                                        </span>
                                        <button
                                            type="button"
                                            title="删除"
                                            className="ml-auto text-muted-foreground opacity-0 hover:text-destructive group-hover:opacity-100"
                                            onClick={() =>
                                                removeArchive(archive.id)
                                            }
                                        >
                                            <Trash2 className="size-3.5" />
                                        </button>
                                    </div>
                                    <div className="text-xs">
                                        {archive.summary}
                                    </div>
                                    {archive.decisions.map((decision, i) => (
                                        <div
                                            key={i}
                                            className="group/d flex items-start gap-1.5 text-xs"
                                        >
                                            <span className="text-muted-foreground">
                                                ·
                                            </span>
                                            <span className="min-w-0 flex-1">
                                                {decision}
                                            </span>
                                            <button
                                                type="button"
                                                title="设为长期记忆"
                                                className="text-muted-foreground opacity-0 hover:text-primary group-hover/d:opacity-100"
                                                onClick={() => {
                                                    if (
                                                        add(
                                                            decision.replace(
                                                                /^（原长期记忆）/,
                                                                ''
                                                            )
                                                        )
                                                    )
                                                        setMessage(
                                                            '已设为长期记忆'
                                                        );
                                                }}
                                            >
                                                <ArrowUpToLine className="size-3.5" />
                                            </button>
                                        </div>
                                    ))}
                                    {archive.tables.length ? (
                                        <div className="text-[11px] text-muted-foreground">
                                            涉及表：{archive.tables.join('、')}
                                        </div>
                                    ) : null}
                                </div>
                            ))}
                        </div>
                    </TabsContent>

                    <TabsContent
                        value="rules"
                        className="flex flex-col gap-1.5"
                    >
                        <div className="text-xs text-muted-foreground">
                            你手写的硬性约定，每次新对话都会带上，AI
                            不会自动修改。
                        </div>
                        <Textarea
                            value={rules}
                            rows={9}
                            maxLength={MAX_AI_RULES_LENGTH}
                            className="text-sm"
                            placeholder={
                                '团队的建模约定，例如：\n- 表名用 biz_ 前缀，小写下划线\n- 金额统一 decimal(18,2)\n- 每张表必须有 created_at、updated_at'
                            }
                            onChange={(e) => setRules(e.target.value)}
                        />
                        <div className="flex items-center gap-2">
                            <span className="text-xs text-muted-foreground">
                                {rules.length} / {MAX_AI_RULES_LENGTH}
                            </span>
                            <Button
                                size="sm"
                                className="ml-auto h-7"
                                disabled={!rulesChanged}
                                onClick={saveRules}
                            >
                                保存规范
                            </Button>
                        </div>
                    </TabsContent>

                    <TabsContent value="schema-map">
                        <SchemaMapTab />
                    </TabsContent>

                    <TabsContent value="files">
                        <label className="flex items-start gap-2 text-sm">
                            <Checkbox
                                className="mt-0.5"
                                checked={!!ai?.allowProjectFiles}
                                onCheckedChange={(v) =>
                                    updateProjectAi({
                                        allowProjectFiles: v === true,
                                    })
                                }
                            />
                            <span>
                                允许助手读取项目文件夹里的文本文件（只读）
                                <span className="block break-all text-xs text-muted-foreground">
                                    {projectDir}
                                    ；只能读
                                    SQL、Markdown、CSV、代码等文本文件，不读
                                    .env、.properties
                                    等配置和密钥文件，疑似密钥的内容会打码。项目文件放在“文档”等大目录时不建议开启。
                                </span>
                            </span>
                        </label>
                    </TabsContent>
                </Tabs>

                {message ? (
                    <div className="text-xs text-muted-foreground">
                        {message}
                    </div>
                ) : null}
            </DialogContent>
        </Dialog>
    );
};
