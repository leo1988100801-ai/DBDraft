import React, { useCallback, useEffect, useState } from 'react';
import { CircleAlert, CircleCheck, RefreshCw } from 'lucide-react';
import { Button } from '@/components/button/button';
import { Input } from '@/components/input/input';
import { Label } from '@/components/label/label';
import type { AiAgentSettings, AiAgentStatus } from '@/lib/ai/ai-bridge';
import { aiBridge } from '@/lib/ai/ai-settings-store';

export const AiAgentsPanel: React.FC = () => {
    const agents = aiBridge?.agents;
    const [settings, setSettings] = useState<AiAgentSettings>({
        cursor: { path: '', model: '' },
    });
    const [status, setStatus] = useState<AiAgentStatus>();
    const [checking, setChecking] = useState(false);
    const [message, setMessage] = useState<string>();

    const detect = useCallback(async () => {
        if (!agents) return;
        setChecking(true);
        try {
            setStatus(await agents.detect());
        } finally {
            setChecking(false);
        }
    }, [agents]);

    useEffect(() => {
        if (!agents) return;
        void agents.settings().then(setSettings);
        void detect();
    }, [agents, detect]);

    if (!agents) {
        return (
            <div className="text-sm text-muted-foreground">
                只有桌面版支持委派外部 Agent
            </div>
        );
    }

    const save = async () => {
        setSettings(await agents.saveSettings(settings));
        setMessage('已保存');
        await detect();
    };

    const setCursor = (patch: Partial<AiAgentSettings['cursor']>) => {
        setMessage(undefined);
        setSettings({ cursor: { ...settings.cursor, ...patch } });
    };

    return (
        <div className="flex flex-col gap-4">
            <div className="text-xs text-muted-foreground">
                助手可以把深度审查、从代码仓库反推表结构等任务委派给你本机安装的
                AI 编程工具。每次委派前都会先问你，工具以只读模式运行。DBDraft
                不打包这些工具，也不保存、不读取它们的账号；这里的配置只保存在这台电脑上，不会写进项目文件。
            </div>

            <div className="flex flex-col gap-3 rounded-md border p-3">
                <div className="flex items-center gap-2">
                    <span className="font-medium">Cursor CLI</span>
                    {status ? (
                        status.available ? (
                            <span className="flex items-center gap-1 text-xs text-green-600">
                                <CircleCheck className="size-3.5" />
                                已检测到 {status.version}
                            </span>
                        ) : (
                            <span className="flex items-center gap-1 text-xs text-amber-600">
                                <CircleAlert className="size-3.5" />
                                不可用
                            </span>
                        )
                    ) : null}
                    <Button
                        size="sm"
                        variant="ghost"
                        className="ml-auto h-7 gap-1 text-xs"
                        disabled={checking}
                        onClick={() => void detect()}
                    >
                        <RefreshCw className="size-3.5" />
                        重新检测
                    </Button>
                </div>
                {status?.path ? (
                    <div className="break-all font-mono text-[11px] text-muted-foreground">
                        {status.path}
                    </div>
                ) : null}
                {status && !status.available ? (
                    <div className="text-xs text-amber-600">
                        {status.reason}
                    </div>
                ) : null}
                <div className="flex flex-col gap-1">
                    <Label className="text-xs">可执行文件路径（可选）</Label>
                    <Input
                        className="h-8 text-xs"
                        placeholder="留空则自动检测，例如 %LOCALAPPDATA%\cursor-agent 或 ~/.local/bin/cursor-agent"
                        value={settings.cursor.path}
                        onChange={(e) => setCursor({ path: e.target.value })}
                    />
                </div>
                <div className="flex flex-col gap-1">
                    <Label className="text-xs">模型（可选）</Label>
                    <Input
                        className="h-8 text-xs"
                        placeholder="留空则使用 Cursor 账号的默认模型；可填 cursor-agent --list-models 列出的名称"
                        value={settings.cursor.model}
                        onChange={(e) => setCursor({ model: e.target.value })}
                    />
                </div>
                <div className="flex items-center gap-2">
                    <Button size="sm" onClick={() => void save()}>
                        保存
                    </Button>
                    {message ? (
                        <span className="text-xs text-muted-foreground">
                            {message}
                        </span>
                    ) : null}
                </div>
                <div className="text-xs text-muted-foreground">
                    没装或没登录时，请按 Cursor 官方文档安装，并在终端运行
                    <code className="mx-1 rounded bg-muted px-1">
                        cursor-agent login
                    </code>
                    登录。Windows 上 Cursor CLI 没有沙箱，DBDraft
                    用只读模式运行它：不能改文件、不能执行命令，但读取范围无法限制在指定目录内。
                </div>
            </div>

            <div className="flex flex-col gap-1 rounded-md border p-3 opacity-60">
                <div className="font-medium">Codex CLI、Claude Code</div>
                <div className="text-xs text-muted-foreground">
                    后续版本支持
                </div>
            </div>
        </div>
    );
};
