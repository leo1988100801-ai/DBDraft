import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/button/button';
import { Checkbox } from '@/components/checkbox/checkbox';
import {
    desktopBridge,
    type AgentInstallPreviewFile,
    type AgentInstallStatus,
    type AgentSkillState,
    type AgentToolState,
} from '@/lib/desktop/desktop-bridge';
import { agentNeedsUpdate } from './agent-status';

const ACTION_LABEL: Record<AgentInstallPreviewFile['action'], string> = {
    create: '新建',
    update: '更新',
    add: '加入 dbdraft 一项',
    unchanged: '没有变化',
    delete: '删除',
    remove: '删除 dbdraft 一项',
    command: '执行命令',
    manual: '需要手动配置',
};

const errorText = (e: unknown) =>
    (e instanceof Error ? e.message : String(e)).replace(
        /^Error invoking remote method '[^']+': (Error: )?/,
        ''
    );

const skillText = (s: AgentSkillState, version: string) =>
    s.installed
        ? `已安装（${s.version ?? '未知版本'}${s.current ? '' : '，当前版本 ' + version}）`
        : '未安装';

const toolText = (t: AgentToolState) =>
    t.problem
        ? `不能自动修改：${t.problem}`
        : t.installed
          ? t.current
              ? '已加入'
              : '已加入，命令路径需要更新'
          : t.detected
            ? '未加入'
            : '本机没有检测到';

type Pending = { remove: boolean; files: AgentInstallPreviewFile[] };

/** 默认勾选：本机检测到或已经装过的。 */
const defaultSelection = (s: AgentInstallStatus) => {
    const claude = s.tools.find((t) => t.id === 'claude-code');
    return new Set([
        ...s.skills
            .filter(
                (k) =>
                    k.id === 'agents' ||
                    k.installed ||
                    claude?.detected ||
                    claude?.installed
            )
            .map((k) => `skill:${k.id}`),
        ...s.tools
            .filter((t) => t.detected || t.installed)
            .map((t) => `tool:${t.id}`),
    ]);
};

export const AgentSection: React.FC<{ open: boolean }> = ({ open }) => {
    const bridge = desktopBridge?.agentInstall;
    const [status, setStatus] = useState<AgentInstallStatus | null>(null);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [pending, setPending] = useState<Pending | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const run = useCallback(async (action: () => Promise<unknown>) => {
        setBusy(true);
        setError('');
        try {
            await action();
        } catch (e) {
            setError(errorText(e));
        } finally {
            setBusy(false);
        }
    }, []);

    useEffect(() => {
        if (!open || !bridge) return;
        setPending(null);
        void run(async () => {
            const s = await bridge.status();
            setStatus(s);
            setSelected(defaultSelection(s));
        });
    }, [open, bridge, run]);

    if (!bridge) return null;
    if (!status) {
        return (
            <p className="text-sm text-muted-foreground">
                {error || '正在检查本机的 Agent 工具……'}
            </p>
        );
    }

    const installed =
        status.skills.some((s) => s.installed) ||
        status.tools.some((t) => t.installed) ||
        status.legacySkill.installed;
    const outdated = agentNeedsUpdate(status);
    const selection = {
        skills: status.skills
            .filter((s) => selected.has(`skill:${s.id}`))
            .map((s) => s.id),
        tools: status.tools
            .filter((t) => selected.has(`tool:${t.id}`))
            .map((t) => t.id),
    };
    const nothingSelected = !selection.skills.length && !selection.tools.length;
    const toggle = (key: string, on: boolean) =>
        setSelected((prev) => {
            const next = new Set(prev);
            if (on) next.add(key);
            else next.delete(key);
            return next;
        });

    const preview = (remove: boolean) =>
        run(async () => {
            const { files } = await bridge.preview({ ...selection, remove });
            setPending({ remove, files });
        });
    const confirm = () =>
        run(async () => {
            const next = pending?.remove
                ? await bridge.remove(selection)
                : await bridge.install(selection);
            setStatus(next);
            setPending(null);
        });
    const runnable = pending?.files.some(
        (f) => f.action !== 'unchanged' && f.action !== 'manual'
    );

    const row = (
        key: string,
        label: string,
        state: string,
        path: string,
        extra?: string
    ) => (
        <label key={key} className="flex items-start gap-2">
            <Checkbox
                className="mt-0.5"
                checked={selected.has(key)}
                disabled={!!pending || busy}
                onCheckedChange={(v) => toggle(key, v === true)}
                data-testid={`agent-${key.replace(':', '-')}`}
            />
            <span className="flex flex-col">
                <span>
                    <span className="font-medium">{label}</span>：{state}
                </span>
                <span className="break-all text-xs text-muted-foreground">
                    {path}
                    {extra ? `（${extra}）` : ''}
                </span>
            </span>
        </label>
    );

    return (
        <div
            className="flex flex-col gap-2 rounded-md border p-3 text-sm"
            data-testid="agent-install"
        >
            <div className="flex items-center justify-between gap-2">
                <span className="font-medium" data-testid="agent-status">
                    {!status.supported
                        ? '不能安装'
                        : !installed
                          ? '未安装'
                          : outdated
                            ? '已安装，有需要更新的内容'
                            : '已安装'}
                </span>
                {status.supported && !pending ? (
                    <div className="flex gap-2">
                        {installed ? (
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={busy || nothingSelected}
                                onClick={() => void preview(true)}
                                data-testid="agent-remove-button"
                            >
                                移除所选...
                            </Button>
                        ) : null}
                        <Button
                            type="button"
                            size="sm"
                            disabled={busy || nothingSelected}
                            onClick={() => void preview(false)}
                            data-testid="agent-install-button"
                        >
                            安装或更新所选...
                        </Button>
                    </div>
                ) : null}
            </div>

            {status.reason ? (
                <p className="text-muted-foreground">{status.reason}</p>
            ) : (
                <>
                    <p className="text-muted-foreground">
                        把 DBDraft 的使用说明（Skill）和 MCP 服务装到 Agent
                        工具里，之后在任何项目里都能让它读设计、查询和导出；每次调用由
                        Agent 指定项目文件。不在列表里的工具，用
                        <code className="mx-1">dbdraft agent-config</code>
                        查看配置写法。
                    </p>
                    <p className="font-medium">使用说明（Skill）</p>
                    <div className="flex flex-col gap-1.5 pl-1">
                        {status.skills.map((s) =>
                            row(
                                `skill:${s.id}`,
                                s.label,
                                skillText(s, status.version),
                                s.path,
                                `${s.readers} 读取`
                            )
                        )}
                    </div>
                    {status.legacySkill.installed ? (
                        <p className="text-amber-600 dark:text-amber-400">
                            Cursor 旧位置还有一份（{status.legacySkill.path}
                            ），安装通用位置时会删除它。
                        </p>
                    ) : null}
                    <p className="font-medium">MCP 服务</p>
                    <div className="flex flex-col gap-1.5 pl-1">
                        {status.tools.map((t) =>
                            row(
                                `tool:${t.id}`,
                                t.label,
                                toolText(t),
                                t.path,
                                t.via === 'cli'
                                    ? '用 Claude Code 自己的命令修改'
                                    : undefined
                            )
                        )}
                    </div>
                </>
            )}

            {pending ? (
                <div
                    className="flex flex-col gap-2 border-t pt-2"
                    data-testid="agent-preview"
                >
                    <p className="font-medium">
                        {pending.remove
                            ? '将要删除以下内容，确认后才会改动：'
                            : '将要写入以下内容，确认后才会改动：'}
                    </p>
                    {pending.files.length ? null : (
                        <p className="text-muted-foreground">
                            所选的项目里没有要改动的内容。
                        </p>
                    )}
                    {pending.files.map((f) => (
                        <div
                            key={`${f.target}:${f.path}`}
                            className="flex flex-col gap-1"
                        >
                            <p className="break-all">
                                <span className="font-medium">
                                    {f.target} · {ACTION_LABEL[f.action]}
                                </span>
                                ：{f.path}
                            </p>
                            {f.note ? (
                                <p
                                    className={
                                        f.action === 'manual'
                                            ? 'text-amber-600 dark:text-amber-400'
                                            : 'text-muted-foreground'
                                    }
                                >
                                    {f.note}
                                </p>
                            ) : null}
                            {f.content ? (
                                <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md border bg-muted/40 p-2 text-xs">
                                    {f.content}
                                </pre>
                            ) : null}
                        </div>
                    ))}
                    <div className="flex justify-end gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => setPending(null)}
                        >
                            {runnable ? '取消' : '返回'}
                        </Button>
                        {runnable ? (
                            <Button
                                type="button"
                                size="sm"
                                variant={
                                    pending.remove ? 'destructive' : 'default'
                                }
                                disabled={busy}
                                onClick={() => void confirm()}
                                data-testid="agent-confirm-button"
                            >
                                {busy
                                    ? '请稍候……'
                                    : pending.remove
                                      ? '确认删除'
                                      : '确认写入'}
                            </Button>
                        ) : null}
                    </div>
                </div>
            ) : null}

            {!pending && installed && status.supported ? (
                <p className="text-muted-foreground">
                    有的工具需要在设置里启用 dbdraft
                    或在第一次调用时确认；新开的对话里生效。
                </p>
            ) : null}
            {error ? <p className="text-destructive">{error}</p> : null}
        </div>
    );
};
