import React, { useEffect } from 'react';
import { ToastAction } from '@/components/toast/toast';
import { useToast } from '@/components/toast/use-toast';
import { desktopBridge } from '@/lib/desktop/desktop-bridge';
import { agentNeedsUpdate } from './agent-status';

const PROMPTED_KEY = 'dbdraft-agent-update-prompted';
let checked = false;

/** 升级 DBDraft 后，装到 Agent 工具的 Skill 或 MCP 配置是旧的：每个版本只提示一次。 */
export const useAgentUpdatePrompt = (openDialog: () => void) => {
    const { toast } = useToast();
    useEffect(() => {
        const bridge = desktopBridge?.agentInstall;
        if (checked || !bridge) return;
        checked = true;
        void bridge
            .status()
            .then((status) => {
                if (!agentNeedsUpdate(status)) return;
                if (localStorage.getItem(PROMPTED_KEY) === status.version) {
                    return;
                }
                localStorage.setItem(PROMPTED_KEY, status.version);
                toast({
                    duration: 20000,
                    title: '装到 Agent 工具的 DBDraft 配置需要更新',
                    description: `当前是 ${status.version}，已装的 Skill 或 MCP 配置是旧版本生成的，或需要迁移位置。`,
                    action: (
                        <ToastAction altText="更新" onClick={openDialog}>
                            更新
                        </ToastAction>
                    ),
                });
            })
            .catch(() => undefined);
    }, [toast, openDialog]);
};
