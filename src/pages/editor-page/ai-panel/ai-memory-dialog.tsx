import React, { useEffect, useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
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
import { Textarea } from '@/components/textarea/textarea';
import {
    MAX_AI_MEMORY_LENGTH,
    MAX_AI_RULES_LENGTH,
} from '@/lib/desktop/project/project-file';
import { Checkbox } from '@/components/checkbox/checkbox';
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

export const AiMemoryDialog: React.FC<{
    open: boolean;
    onOpenChange: (open: boolean) => void;
}> = ({ open, onOpenChange }) => {
    const project = useProject();
    const ai = project?.project.ai;
    const memories = ai?.memories ?? [];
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

    const add = () => {
        const result = addMemory(newMemory, 'user');
        if (!result.ok) {
            setMessage(result.error);
            return;
        }
        setNewMemory('');
        setMessage(result.masked ? '已添加，疑似密钥的内容已打码' : undefined);
    };

    const rulesChanged = rules !== (ai?.rules ?? '');

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-2xl" showClose>
                <DialogHeader>
                    <DialogTitle>项目规范、记忆与文件</DialogTitle>
                    <DialogDescription>
                        保存在项目文件（.dbm）里，复制或用 git
                        共享项目时会一起带给同事；AI
                        助手每次新对话或内容有改动时会读取。不要在这里写密码或密钥。
                    </DialogDescription>
                </DialogHeader>

                <div className="flex flex-col gap-1.5">
                    <Label>项目规范</Label>
                    <Textarea
                        value={rules}
                        rows={6}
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
                </div>

                <div className="flex flex-col gap-1.5">
                    <Label>项目记忆（{memories.length}）</Label>
                    <div className="text-xs text-muted-foreground">
                        AI
                        在对话中记下的约定和决定，也可以手动添加；标注“AI”的是助手记的。
                    </div>
                    <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
                        {memories.length === 0 ? (
                            <div className="py-2 text-sm text-muted-foreground">
                                还没有记忆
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
                                            if (e.key === 'Enter') {
                                                updateMemory(
                                                    memory.id,
                                                    editing.text
                                                );
                                                setEditing(undefined);
                                            }
                                        }}
                                    />
                                    <Button
                                        size="sm"
                                        className="h-8"
                                        onClick={() => {
                                            updateMemory(
                                                memory.id,
                                                editing.text
                                            );
                                            setEditing(undefined);
                                        }}
                                    >
                                        保存
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        className="h-8"
                                        onClick={() => setEditing(undefined)}
                                    >
                                        取消
                                    </Button>
                                </div>
                            ) : (
                                <div
                                    key={memory.id}
                                    className="group flex items-start gap-2 rounded px-1.5 py-1 text-sm hover:bg-accent"
                                >
                                    <span className="mt-0.5 w-6 shrink-0 text-[11px] text-muted-foreground">
                                        {memory.source === 'ai' ? 'AI' : ''}
                                    </span>
                                    <span className="min-w-0 flex-1 break-words">
                                        {memory.text}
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
                                        onClick={() => removeMemory(memory.id)}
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
                            placeholder="添加一条约定，例如：状态字段统一用 tinyint，注释写明取值"
                            onChange={(e) => setNewMemory(e.target.value)}
                            onKeyDown={(e) => {
                                if (
                                    e.key === 'Enter' &&
                                    !e.nativeEvent.isComposing
                                )
                                    add();
                            }}
                        />
                        <Button
                            size="sm"
                            variant="outline"
                            className="h-8 gap-1"
                            disabled={!newMemory.trim()}
                            onClick={add}
                        >
                            <Plus className="size-3.5" />
                            添加
                        </Button>
                    </div>
                </div>

                <div className="flex flex-col gap-1.5 border-t pt-3">
                    <Label>文件访问</Label>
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
                </div>

                {message ? (
                    <div className="text-xs text-muted-foreground">
                        {message}
                    </div>
                ) : null}
            </DialogContent>
        </Dialog>
    );
};
