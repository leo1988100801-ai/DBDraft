import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/button/button';
import { Checkbox } from '@/components/checkbox/checkbox';
import {
    desktopBridge,
    type AgentInstallPreviewFile,
    type AgentInstallStatus,
} from '@/lib/desktop/desktop-bridge';
import { agentNeedsUpdate } from './agent-status';

const ACTION_LABEL: Record<AgentInstallPreviewFile['action'], string> = {
    create: '新建',
    update: '更新',
    add: '加入 dbdraft 一项',
    unchanged: '没有变化',
};

const errorText = (e: unknown) =>
    (e instanceof Error ? e.message : String(e)).replace(
        /^Error invoking remote method '[^']+': (Error: )?/,
        ''
    );

type Pending =
    | { kind: 'install'; files: AgentInstallPreviewFile[] }
    | { kind: 'remove' };

export const AgentSection: React.FC<{ open: boolean }> = ({ open }) => {
    const bridge = desktopBridge?.agentInstall;
    const [status, setStatus] = useState<AgentInstallStatus | null>(null);
    const [withMcp, setWithMcp] = useState(true);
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
            if (s.cursor.skill.installed) setWithMcp(s.cursor.mcp.installed);
        });
    }, [open, bridge, run]);

    if (!bridge) return null;
    if (!status) {
        return (
            <p className="text-sm text-muted-foreground">
                {error || '正在检查 Cursor……'}
            </p>
        );
    }
    const { skill, mcp } = status.cursor;
    const installed = skill.installed || mcp.installed;
    const outdated = agentNeedsUpdate(status);

    const preview = () =>
        run(async () => {
            const { files } = await bridge.preview({ mcp: withMcp });
            setPending({ kind: 'install', files });
        });
    const confirm = () =>
        run(async () => {
            const next =
                pending?.kind === 'remove'
                    ? await bridge.remove()
                    : await bridge.install({ mcp: withMcp });
            setStatus(next);
            setPending(null);
        });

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
                            ? '已安装，有新版本'
                            : '已安装'}
                </span>
                {status.supported && !pending ? (
                    <div className="flex gap-2">
                        {installed ? (
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() => setPending({ kind: 'remove' })}
                                data-testid="agent-remove-button"
                            >
                                移除
                            </Button>
                        ) : null}
                        {!installed || outdated ? (
                            <Button
                                type="button"
                                size="sm"
                                disabled={busy}
                                onClick={() => void preview()}
                                data-testid="agent-install-button"
                            >
                                {installed ? '更新...' : '安装...'}
                            </Button>
                        ) : null}
                    </div>
                ) : null}
            </div>

            {status.reason ? (
                <p className="text-muted-foreground">{status.reason}</p>
            ) : (
                <>
                    <p className="text-muted-foreground">
                        把 DBDraft 的使用说明（Skill）装到 Cursor，可选同时加入
                        MCP 服务。之后在 Cursor
                        的任何项目里都能让它读设计、查询和导出；每次调用由
                        Cursor 指定项目文件。
                        {status.cursor.detected
                            ? ''
                            : ' 本机没有找到 Cursor 的配置目录（~/.cursor），安装时会新建。'}
                    </p>
                    <ul className="list-disc pl-5 text-muted-foreground">
                        <li>
                            Skill：
                            {skill.installed
                                ? `已安装（${skill.version ?? '未知版本'}${skill.current ? '' : '，当前版本 ' + status.version}）`
                                : '未安装'}
                            <span className="break-all">（{skill.path}）</span>
                        </li>
                        <li>
                            MCP：
                            {mcp.installed
                                ? mcp.current
                                    ? '已加入'
                                    : '已加入，命令路径需要更新'
                                : '未加入'}
                            <span className="break-all">（{mcp.path}）</span>
                        </li>
                    </ul>
                    {mcp.error ? (
                        <p className="text-amber-600 dark:text-amber-400">
                            {mcp.error}
                        </p>
                    ) : null}
                    {!pending && (!installed || outdated) ? (
                        <label className="flex items-center gap-2">
                            <Checkbox
                                checked={withMcp}
                                onCheckedChange={(v) => setWithMcp(v === true)}
                                data-testid="agent-with-mcp"
                            />
                            同时写入 Cursor 的 MCP 配置
                        </label>
                    ) : null}
                </>
            )}

            {pending ? (
                <div
                    className="flex flex-col gap-2 border-t pt-2"
                    data-testid="agent-preview"
                >
                    {pending.kind === 'remove' ? (
                        <>
                            <p className="font-medium">将要删除：</p>
                            <ul className="list-disc pl-5">
                                {skill.installed ? (
                                    <li className="break-all">{skill.path}</li>
                                ) : null}
                                {mcp.installed ? (
                                    <li className="break-all">
                                        {mcp.path} 里的 dbdraft
                                        一项（其他条目不变，改动前留一份备份）
                                    </li>
                                ) : null}
                            </ul>
                        </>
                    ) : (
                        <>
                            <p className="font-medium">
                                将要写入以下文件，确认后才会改动：
                            </p>
                            {pending.files.map((f) => (
                                <div
                                    key={f.path}
                                    className="flex flex-col gap-1"
                                >
                                    <p className="break-all">
                                        <span className="font-medium">
                                            {ACTION_LABEL[f.action]}
                                        </span>
                                        ：{f.path}
                                    </p>
                                    {f.note ? (
                                        <p className="text-muted-foreground">
                                            {f.note}
                                        </p>
                                    ) : null}
                                    <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md border bg-muted/40 p-2 text-xs">
                                        {f.content}
                                    </pre>
                                </div>
                            ))}
                        </>
                    )}
                    <div className="flex justify-end gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => setPending(null)}
                        >
                            取消
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            variant={
                                pending.kind === 'remove'
                                    ? 'destructive'
                                    : 'default'
                            }
                            disabled={busy}
                            onClick={() => void confirm()}
                            data-testid="agent-confirm-button"
                        >
                            {busy
                                ? '请稍候……'
                                : pending.kind === 'remove'
                                  ? '确认删除'
                                  : '确认写入'}
                        </Button>
                    </div>
                </div>
            ) : null}

            {!pending && installed && !outdated && status.supported ? (
                <p className="text-muted-foreground">
                    Cursor 需要在设置的 MCP 页里启用 dbdraft
                    才能调用；新开的对话里生效。
                </p>
            ) : null}
            {error ? <p className="text-destructive">{error}</p> : null}
        </div>
    );
};
