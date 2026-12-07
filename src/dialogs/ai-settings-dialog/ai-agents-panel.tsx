import React, { useCallback, useEffect, useState } from 'react';
import { CircleAlert, CircleCheck, RefreshCw } from 'lucide-react';
import { Button } from '@/components/button/button';
import { Input } from '@/components/input/input';
import { Label } from '@/components/label/label';
import {
    AI_AGENTS,
    type AiAgentId,
    type AiAgentInfo,
    type AiAgentSettings,
    type AiAgentStatus,
} from '@/lib/ai/ai-bridge';
import { aiBridge } from '@/lib/ai/ai-settings-store';

const emptySettings = () =>
    Object.fromEntries(
        AI_AGENTS.map((agent) => [agent.id, { path: '', model: '' }])
    ) as AiAgentSettings;

const AgentCard: React.FC<{
    agent: AiAgentInfo;
    value: AiAgentSettings[AiAgentId];
    status?: AiAgentStatus;
    checking: boolean;
    onChange: (patch: Partial<AiAgentSettings[AiAgentId]>) => void;
    onDetect: () => void;
}> = ({ agent, value, status, checking, onChange, onDetect }) => (
    <div className="flex flex-col gap-2 rounded-md border p-3">
        <div className="flex items-center gap-2">
            <span className="font-medium">{agent.label}</span>
            {status ? (
                status.available ? (
                    <span className="flex min-w-0 items-center gap-1 text-xs text-green-600">
                        <CircleCheck className="size-3.5 shrink-0" />
                        <span className="truncate">
                            已检测到 {status.version}
                        </span>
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
                onClick={onDetect}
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
            <div className="text-xs text-amber-600">{status.reason}</div>
        ) : null}
        <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
                <Label className="text-xs">可执行文件路径（可选）</Label>
                <Input
                    className="h-8 text-xs"
                    placeholder={agent.pathHint}
                    title={agent.pathHint}
                    value={value.path}
                    onChange={(e) => onChange({ path: e.target.value })}
                />
            </div>
            <div className="flex flex-col gap-1">
                <Label className="text-xs">模型（可选）</Label>
                <Input
                    className="h-8 text-xs"
                    placeholder={agent.modelHint}
                    title={agent.modelHint}
                    value={value.model}
                    onChange={(e) => onChange({ model: e.target.value })}
                />
            </div>
        </div>
        <div className="text-xs text-muted-foreground">
            {agent.readOnly}没装或没登录时，请按官方文档安装，并在终端运行
            <code className="mx-1 rounded bg-muted px-1">{agent.login}</code>
            登录。
        </div>
    </div>
);

export const AiAgentsPanel: React.FC = () => {
    const agents = aiBridge?.agents;
    const [settings, setSettings] = useState<AiAgentSettings>(emptySettings);
    const [statuses, setStatuses] = useState<
        Partial<Record<AiAgentId, AiAgentStatus>>
    >({});
    const [checking, setChecking] = useState<Set<AiAgentId>>(new Set());
    const [message, setMessage] = useState<string>();

    const detect = useCallback(
        async (id: AiAgentId) => {
            if (!agents) return;
            setChecking((s) => new Set(s).add(id));
            try {
                const status = await agents.detect(id);
                setStatuses((s) => ({ ...s, [id]: status }));
            } finally {
                setChecking((s) => {
                    const next = new Set(s);
                    next.delete(id);
                    return next;
                });
            }
        },
        [agents]
    );

    const detectAll = useCallback(
        () => Promise.all(AI_AGENTS.map((agent) => detect(agent.id))),
        [detect]
    );

    useEffect(() => {
        if (!agents) return;
        void agents.settings().then(setSettings);
        void detectAll();
    }, [agents, detectAll]);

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
        await detectAll();
    };

    const change = (
        id: AiAgentId,
        patch: Partial<AiAgentSettings[AiAgentId]>
    ) => {
        setMessage(undefined);
        setSettings((s) => ({ ...s, [id]: { ...s[id], ...patch } }));
    };

    return (
        <div className="flex flex-col gap-3">
            <div className="text-xs text-muted-foreground">
                助手可以把深度审查、从代码仓库反推表结构等任务委派给你本机安装的
                AI 编程工具，你也可以在对话里点名（如“让 Claude Code
                看看”）。每次委派前都会先问你，工具以只读方式运行。DBDraft
                不打包这些工具，也不保存、不读取它们的账号；这里的配置只保存在这台电脑上，不会写进项目文件。
            </div>
            <div className="flex max-h-[52vh] flex-col gap-3 overflow-y-auto pr-1">
                {AI_AGENTS.map((agent) => (
                    <AgentCard
                        key={agent.id}
                        agent={agent}
                        value={settings[agent.id]}
                        status={statuses[agent.id]}
                        checking={checking.has(agent.id)}
                        onChange={(patch) => change(agent.id, patch)}
                        onDetect={() => void detect(agent.id)}
                    />
                ))}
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
        </div>
    );
};
