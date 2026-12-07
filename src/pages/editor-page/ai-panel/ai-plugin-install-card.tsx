import React from 'react';
import { CircleAlert, Puzzle } from 'lucide-react';
import { Button } from '@/components/button/button';
import { cn } from '@/lib/utils';
import type { PluginInstallItem } from '@/lib/ai/ai-chat-store';
import { databasesLabel } from '@/lib/ai/skill-format';
import {
    approvePluginInstall,
    rejectPluginInstall,
} from '@/lib/ai/plugin-install';
import { AiPluginChecks } from '@/dialogs/ai-settings-dialog/ai-plugin-checks';

const STATUS_LABEL: Record<PluginInstallItem['status'], string> = {
    checking: '检查中',
    confirm: '等待你确认',
    blocked: '未通过检查',
    installing: '安装中',
    installed: '已安装',
    rejected: '未安装',
    failed: '安装失败',
};

export const AiPluginInstallCard: React.FC<{
    sessionKey: string;
    item: PluginInstallItem;
}> = ({ sessionKey, item }) => {
    const confirming = item.status === 'confirm';
    return (
        <div
            className={cn(
                'flex flex-col gap-1.5 rounded-md border px-2.5 py-2 text-xs',
                confirming && 'border-primary/60 bg-primary/5'
            )}
        >
            <div className="flex flex-wrap items-center gap-x-1.5">
                <Puzzle className="size-3.5 shrink-0 text-primary" />
                <span className="shrink-0 font-medium">
                    安装插件：{item.title}
                </span>
                <span className="font-mono text-muted-foreground">
                    {item.name} · v{item.version}
                </span>
                <span
                    className={cn(
                        'ml-auto shrink-0 text-muted-foreground',
                        (item.status === 'failed' ||
                            item.status === 'blocked') &&
                            'text-destructive'
                    )}
                >
                    {STATUS_LABEL[item.status]}
                </span>
            </div>
            <div className="text-muted-foreground">
                DBDraft 官方插件 · {databasesLabel(item.databases)}
            </div>
            <div>{item.description}</div>
            {item.tools.length ? (
                <div className="flex flex-col gap-0.5">
                    <span className="text-muted-foreground">
                        提供给助手的工具：
                    </span>
                    {item.tools.map((tool) => (
                        <div key={tool.name}>
                            <span className="font-mono">{tool.name}</span>
                            <span className="text-muted-foreground">
                                {' '}
                                {tool.description}
                            </span>
                        </div>
                    ))}
                </div>
            ) : null}
            {item.checks ? (
                <AiPluginChecks
                    checks={item.checks}
                    className="rounded border px-2 py-1.5"
                />
            ) : item.status === 'checking' ? (
                <div className="text-muted-foreground">正在下载并检查插件…</div>
            ) : null}

            {confirming ? (
                <div className="flex gap-2">
                    <Button
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() =>
                            void approvePluginInstall(sessionKey, item.id)
                        }
                    >
                        安装
                    </Button>
                    <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => rejectPluginInstall(sessionKey, item.id)}
                    >
                        拒绝
                    </Button>
                </div>
            ) : null}

            {item.status === 'installed' ? (
                <div className="text-muted-foreground">
                    从下一条消息起可用，可以在「AI 设置 →
                    插件市场」里停用或卸载。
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
