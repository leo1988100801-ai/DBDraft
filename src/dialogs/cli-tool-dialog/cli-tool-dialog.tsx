import React, { useCallback, useEffect, useState } from 'react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/dialog/dialog';
import { Button } from '@/components/button/button';
import {
    desktopBridge,
    type CliInstallStatus,
} from '@/lib/desktop/desktop-bridge';
import { useProject } from '@/lib/desktop/project/project-store';
import { AgentSection } from './agent-section';

export interface CliToolDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

const mcpConfig = (status: CliInstallStatus, project?: string) =>
    JSON.stringify(
        {
            mcpServers: {
                dbdraft: {
                    command: status.mcp.command,
                    args: [
                        ...status.mcp.args,
                        'mcp',
                        '--project',
                        project ?? '<项目.dbm 的完整路径>',
                    ],
                },
            },
        },
        null,
        2
    );

const CopyBlock: React.FC<{ text: string; testId: string }> = ({
    text,
    testId,
}) => {
    const [copied, setCopied] = useState(false);
    return (
        <div className="relative">
            <pre
                className="overflow-auto whitespace-pre-wrap break-all rounded-md border bg-muted/40 p-3 pr-16 text-xs"
                data-testid={testId}
            >
                {text}
            </pre>
            <Button
                type="button"
                size="sm"
                variant="outline"
                className="absolute right-2 top-2 h-6 px-2 text-xs"
                onClick={() => {
                    void navigator.clipboard.writeText(text).then(() => {
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                    });
                }}
            >
                {copied ? '已复制' : '复制'}
            </Button>
        </div>
    );
};

export const CliToolDialog: React.FC<CliToolDialogProps> = ({
    open,
    onOpenChange,
}) => {
    const bridge = desktopBridge?.cliInstall;
    const project = useProject();
    const [status, setStatus] = useState<CliInstallStatus | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const run = useCallback(async (action: () => Promise<CliInstallStatus>) => {
        setBusy(true);
        setError('');
        try {
            setStatus(await action());
        } catch (e) {
            setError(
                (e instanceof Error ? e.message : String(e)).replace(
                    /^Error invoking remote method '[^']+': (Error: )?/,
                    ''
                )
            );
        } finally {
            setBusy(false);
        }
    }, []);

    useEffect(() => {
        if (open && bridge) void run(bridge.status);
    }, [open, bridge, run]);

    return (
        <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
            <DialogContent
                className="flex max-h-[85vh] w-[min(640px,92vw)] max-w-none flex-col gap-4 overflow-y-auto"
                showClose
                data-testid="cli-tool-dialog"
            >
                <DialogHeader>
                    <DialogTitle>命令行与 Agent 工具</DialogTitle>
                    <DialogDescription>
                        在终端，或 Cursor、Claude Code 等 Agent 里用 dbdraft
                        命令读设计、查询真实库、导出，也可以作为 MCP 服务接入。
                        连接要在连接设置里勾选“允许命令行使用”后才能用。
                    </DialogDescription>
                </DialogHeader>

                {desktopBridge?.agentInstall ? (
                    <div className="flex flex-col gap-2 text-sm">
                        <p className="font-medium">安装到 Agent 工具</p>
                        <AgentSection open={open} />
                    </div>
                ) : null}

                <p className="-mb-2 text-sm font-medium">命令行（PATH）</p>

                {!bridge ? (
                    <p className="text-sm">只有桌面版可以安装命令行工具。</p>
                ) : !status ? (
                    <p className="text-sm text-muted-foreground">
                        {error || '正在检查……'}
                    </p>
                ) : (
                    <>
                        <div
                            className="flex flex-col gap-1 rounded-md border p-3 text-sm"
                            data-testid="cli-install-status"
                        >
                            <div className="flex items-center justify-between gap-2">
                                <span className="font-medium">
                                    {!status.supported
                                        ? '不能安装'
                                        : status.installed
                                          ? `已安装到${status.location}`
                                          : '未安装'}
                                </span>
                                {status.supported ? (
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant={
                                            status.installed
                                                ? 'outline'
                                                : 'default'
                                        }
                                        disabled={busy}
                                        onClick={() =>
                                            void run(
                                                status.installed
                                                    ? bridge.remove
                                                    : bridge.install
                                            )
                                        }
                                        data-testid="cli-install-button"
                                    >
                                        {busy
                                            ? '请稍候……'
                                            : status.installed
                                              ? '移除'
                                              : '安装'}
                                    </Button>
                                ) : null}
                            </div>
                            {status.reason ? (
                                <p className="text-muted-foreground">
                                    {status.reason}
                                </p>
                            ) : null}
                            {status.supported && !status.installed ? (
                                <p className="text-muted-foreground">
                                    安装后可以在终端里直接输入 dbdraft
                                    {status.platform === 'win32'
                                        ? '（加入当前用户的 PATH，不需要管理员权限）'
                                        : `（在 ${status.location} 建链接）`}
                                    。
                                </p>
                            ) : null}
                            {status.conflict ? (
                                <p className="text-amber-600 dark:text-amber-400">
                                    {status.conflict}
                                </p>
                            ) : null}
                            {status.installed && status.note ? (
                                <p className="text-muted-foreground">
                                    {status.note}
                                </p>
                            ) : null}
                            {error ? (
                                <p className="text-destructive">{error}</p>
                            ) : null}
                        </div>

                        <div className="flex flex-col gap-2 text-sm">
                            <p className="font-medium">常用命令</p>
                            <CopyBlock
                                testId="cli-usage"
                                text={[
                                    'dbdraft --help',
                                    'dbdraft guide',
                                    `dbdraft info --project ${project?.path ?? '<项目.dbm>'}`,
                                ].join('\n')}
                            />
                            <p className="font-medium">
                                只给当前项目用的 MCP 配置
                            </p>
                            <p className="text-muted-foreground">
                                手动加到某个项目的 .cursor/mcp.json 或 Claude
                                Code 的 MCP
                                配置里，固定使用当前项目。命令写的是完整路径，不安装到
                                PATH 也能用；DBDraft
                                换了安装位置后需要重新复制。
                            </p>
                            <CopyBlock
                                testId="cli-mcp-config"
                                text={mcpConfig(status, project?.path)}
                            />
                        </div>
                    </>
                )}
            </DialogContent>
        </Dialog>
    );
};
