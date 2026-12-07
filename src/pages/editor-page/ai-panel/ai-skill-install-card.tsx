import React, { useState } from 'react';
import { ChevronDown, ChevronRight, CircleAlert, Store } from 'lucide-react';
import { Button } from '@/components/button/button';
import { cn } from '@/lib/utils';
import type { SkillInstallItem } from '@/lib/ai/ai-chat-store';
import { databasesLabel, parseSkillContent } from '@/lib/ai/skill-format';
import {
    approveSkillInstall,
    rejectSkillInstall,
} from '@/lib/ai/skill-install';
import { AiMarkdown } from './ai-message';

const STATUS_LABEL: Record<SkillInstallItem['status'], string> = {
    confirm: '等待你确认',
    installing: '安装中',
    installed: '已安装',
    rejected: '未安装',
    failed: '安装失败',
};

export const AiSkillInstallCard: React.FC<{
    sessionKey: string;
    item: SkillInstallItem;
}> = ({ sessionKey, item }) => {
    const confirming = item.status === 'confirm';
    const [open, setOpen] = useState(false);
    const [scope, setScope] = useState<'global' | 'project'>('project');

    return (
        <div
            className={cn(
                'flex flex-col gap-1.5 rounded-md border px-2.5 py-2 text-xs',
                confirming && 'border-primary/60 bg-primary/5'
            )}
        >
            <div className="flex items-center gap-1.5">
                <Store className="size-3.5 shrink-0 text-primary" />
                <span className="font-medium">安装 Skill：{item.title}</span>
                <span className="font-mono text-muted-foreground">
                    {item.name} · v{item.version}
                </span>
                <span
                    className={cn(
                        'ml-auto shrink-0 text-muted-foreground',
                        item.status === 'failed' && 'text-destructive'
                    )}
                >
                    {STATUS_LABEL[item.status]}
                    {item.status === 'installed' && item.scope
                        ? `到${item.scope === 'project' ? '本项目' : '本机'}`
                        : ''}
                </span>
            </div>
            <div className="text-muted-foreground">
                {item.official
                    ? 'DBDraft 官方源'
                    : `第三方来源：${item.sourceTitle}`}
                {' · '}
                {databasesLabel(item.databases)}
            </div>
            <div>{item.description}</div>
            {!item.official && confirming ? (
                <div className="text-amber-700">
                    第三方来源的内容未经 DBDraft 审核，请先看完全文。
                </div>
            ) : null}

            <button
                type="button"
                className="flex items-center gap-1 text-muted-foreground hover:text-foreground"
                onClick={() => setOpen(!open)}
            >
                {open ? (
                    <ChevronDown className="size-3" />
                ) : (
                    <ChevronRight className="size-3" />
                )}
                查看全文
            </button>
            {open ? (
                <div className="max-h-64 overflow-auto rounded border px-2 py-1.5 text-sm">
                    {item.content !== undefined ? (
                        <AiMarkdown
                            text={parseSkillContent(item.content).body}
                        />
                    ) : item.error ? null : (
                        <span className="text-muted-foreground">加载中…</span>
                    )}
                </div>
            ) : null}

            {confirming ? (
                <>
                    <div className="flex flex-wrap items-center gap-3">
                        <span className="text-muted-foreground">安装到</span>
                        <label className="flex items-center gap-1.5">
                            <input
                                type="radio"
                                checked={scope === 'project'}
                                onChange={() => setScope('project')}
                            />
                            本项目（存进 .dbm，随项目共享）
                        </label>
                        <label className="flex items-center gap-1.5">
                            <input
                                type="radio"
                                checked={scope === 'global'}
                                onChange={() => setScope('global')}
                            />
                            本机（所有项目可用）
                        </label>
                    </div>
                    <div className="flex gap-2">
                        <Button
                            size="sm"
                            className="h-7 text-xs"
                            onClick={() =>
                                void approveSkillInstall(
                                    sessionKey,
                                    item.id,
                                    scope
                                )
                            }
                        >
                            安装
                        </Button>
                        <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            onClick={() =>
                                rejectSkillInstall(sessionKey, item.id)
                            }
                        >
                            拒绝
                        </Button>
                    </div>
                </>
            ) : null}

            {item.status === 'installed' ? (
                <div className="text-muted-foreground">
                    从下一条消息起生效，可以在「AI 设置 → Skill
                    与规范」里修改或停用。
                </div>
            ) : null}
            {item.error ? (
                <div className="flex items-start gap-1.5 text-destructive">
                    <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                    <span className="break-all">{item.error}</span>
                </div>
            ) : null}
        </div>
    );
};
