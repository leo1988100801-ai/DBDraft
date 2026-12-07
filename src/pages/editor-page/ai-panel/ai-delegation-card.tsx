import React, { useEffect, useState } from 'react';
import {
    Bot,
    ChevronDown,
    ChevronRight,
    CircleAlert,
    FolderOpen,
} from 'lucide-react';
import { Button } from '@/components/button/button';
import { cn } from '@/lib/utils';
import { aiBridge } from '@/lib/ai/ai-settings-store';
import { agentInfo } from '@/lib/ai/ai-bridge';
import type { DelegationItem } from '@/lib/ai/ai-chat-store';
import {
    approveDelegation,
    cancelDelegation,
    rejectDelegation,
    setDelegationRepo,
} from '@/lib/ai/delegation';
import { AiMarkdown } from './ai-message';

const STATUS_LABEL: Record<DelegationItem['status'], string> = {
    confirm: '等待你确认',
    running: '运行中',
    done: '已完成',
    failed: '失败',
    rejected: '已拒绝',
    cancelled: '已取消',
};

const formatDuration = (ms: number) => {
    const s = Math.max(0, Math.round(ms / 1000));
    return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
};

const Elapsed: React.FC<{ since: number }> = ({ since }) => {
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, []);
    return <>{formatDuration(now - since)}</>;
};

export const AiDelegationCard: React.FC<{
    sessionKey: string;
    item: DelegationItem;
}> = ({ sessionKey, item }) => {
    const [showTask, setShowTask] = useState(item.status === 'confirm');
    const [showSteps, setShowSteps] = useState(false);
    const [useRepo, setUseRepo] = useState(item.needRepo);
    const confirming = item.status === 'confirm';
    const agent = agentInfo(item.agent);

    useEffect(() => {
        if (!confirming) setShowTask(false);
    }, [confirming]);

    const pickRepo = async () => {
        const dir = await aiBridge?.agents?.pickRepo();
        if (dir) setDelegationRepo(sessionKey, item.id, dir);
    };

    const materials = [
        item.tables.length
            ? `${item.tableCount} 张表的结构（${item.tables.slice(0, 6).join('、')}${item.tables.length > 6 ? ' 等' : ''}）`
            : `整个关系图（${item.tableCount} 张表）的结构`,
        ...(item.withRules ? ['项目规范与长期记忆'] : []),
    ];

    return (
        <div
            className={cn(
                'flex flex-col gap-1.5 rounded-md border px-2.5 py-2 text-xs',
                confirming && 'border-primary/60 bg-primary/5'
            )}
        >
            <div className="flex items-center gap-1.5">
                <Bot className="size-3.5 shrink-0 text-primary" />
                <span className="font-medium">委派给 {agent.label}</span>
                <span
                    className={cn(
                        'ml-auto shrink-0 text-muted-foreground',
                        item.status === 'running' && 'animate-pulse',
                        item.status === 'failed' && 'text-destructive'
                    )}
                >
                    {STATUS_LABEL[item.status]}
                    {item.status === 'running' && item.startedAt ? (
                        <>
                            {' · '}
                            <Elapsed since={item.startedAt} />
                        </>
                    ) : item.durationMs ? (
                        ` · ${formatDuration(item.durationMs)}`
                    ) : null}
                </span>
            </div>
            <div>{item.summary}</div>

            <button
                type="button"
                className="flex items-center gap-1 text-muted-foreground hover:text-foreground"
                onClick={() => setShowTask(!showTask)}
            >
                {showTask ? (
                    <ChevronDown className="size-3" />
                ) : (
                    <ChevronRight className="size-3" />
                )}
                任务说明与材料
            </button>
            {showTask ? (
                <div className="flex flex-col gap-1 rounded bg-muted/60 px-2 py-1.5">
                    <div className="max-h-40 overflow-auto whitespace-pre-wrap break-words">
                        {item.task}
                    </div>
                    <div className="text-muted-foreground">
                        附带材料：{materials.join('；')}
                    </div>
                </div>
            ) : null}

            {confirming ? (
                <div className="flex flex-col gap-1.5">
                    <div className="flex flex-col gap-1">
                        <label className="flex items-center gap-1.5">
                            <input
                                type="radio"
                                checked={!useRepo}
                                onChange={() => {
                                    setUseRepo(false);
                                    setDelegationRepo(
                                        sessionKey,
                                        item.id,
                                        undefined
                                    );
                                }}
                            />
                            只用临时目录（只放上面的材料，用完删除）
                        </label>
                        <label className="flex items-center gap-1.5">
                            <input
                                type="radio"
                                checked={useRepo}
                                onChange={() => setUseRepo(true)}
                            />
                            同时只读访问代码仓库
                        </label>
                        {useRepo ? (
                            <div className="flex items-center gap-1.5 pl-5">
                                <span className="min-w-0 flex-1 truncate font-mono text-[11px]">
                                    {item.repoDir ?? '尚未选择'}
                                </span>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-6 gap-1 px-2 text-xs"
                                    onClick={pickRepo}
                                >
                                    <FolderOpen className="size-3" />
                                    选择
                                </Button>
                            </div>
                        ) : null}
                    </div>
                    <div className="text-muted-foreground">
                        {agent.readOnly}用量记在你自己的{agent.account}上。
                    </div>
                    <div className="flex gap-2">
                        <Button
                            size="sm"
                            className="h-7 text-xs"
                            disabled={useRepo && !item.repoDir}
                            onClick={() =>
                                void approveDelegation(sessionKey, item.id)
                            }
                        >
                            允许委派
                        </Button>
                        <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            onClick={() =>
                                rejectDelegation(sessionKey, item.id)
                            }
                        >
                            拒绝
                        </Button>
                    </div>
                </div>
            ) : null}

            {item.repoDir && !confirming ? (
                <div className="truncate text-muted-foreground">
                    代码仓库（只读）：
                    <span className="font-mono">{item.repoDir}</span>
                </div>
            ) : null}

            {item.progress.length ? (
                <>
                    <button
                        type="button"
                        className="flex items-center gap-1 text-muted-foreground hover:text-foreground"
                        onClick={() => setShowSteps(!showSteps)}
                    >
                        {showSteps ? (
                            <ChevronDown className="size-3" />
                        ) : (
                            <ChevronRight className="size-3" />
                        )}
                        执行步骤（{item.progress.length}）
                        {item.status === 'running' && !showSteps ? (
                            <span className="truncate">
                                ：{item.progress[item.progress.length - 1]}
                            </span>
                        ) : null}
                    </button>
                    {showSteps ? (
                        <div className="max-h-32 overflow-auto pl-4 font-mono text-[11px] text-muted-foreground">
                            {item.progress.map((step, i) => (
                                <div key={i} className="truncate">
                                    {step}
                                </div>
                            ))}
                        </div>
                    ) : null}
                </>
            ) : null}

            {item.status === 'running' ? (
                <div>
                    <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => void cancelDelegation(item.id)}
                    >
                        取消
                    </Button>
                </div>
            ) : null}

            {item.status === 'done' && item.result ? (
                <div className="rounded border px-2 py-1.5 text-sm">
                    <AiMarkdown text={item.result} />
                </div>
            ) : null}

            {item.status === 'failed' && item.error ? (
                <div className="flex items-start gap-1.5 text-destructive">
                    <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                    <span className="break-all">{item.error}</span>
                </div>
            ) : null}
        </div>
    );
};
