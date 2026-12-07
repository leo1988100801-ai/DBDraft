import React from 'react';
import { Sparkles } from 'lucide-react';
import { Button } from '@/components/button/button';
import { cn } from '@/lib/utils';
import { useProject } from '@/lib/desktop/project/project-store';
import { isAiSupported } from '@/lib/ai/ai-settings-store';
import { useChat } from '@/lib/ai/ai-chat-store';
import { toggleAiPanel, useAiPanelOpen } from '../ai-panel/ai-panel-store';

export const AiButton: React.FC = () => {
    const project = useProject();
    const open = useAiPanelOpen();
    const chat = useChat(project?.project.id ?? '');
    if (!project || !isAiSupported()) return null;
    const enabled = !!project.project.ai?.enabled;
    const busy = chat.status !== 'idle';
    return (
        <Button
            type="button"
            variant={open ? 'default' : 'outline'}
            className="h-7 gap-1.5 px-2.5 text-xs"
            onClick={toggleAiPanel}
            title={enabled ? 'AI 助手' : 'AI 助手（本项目未开启）'}
            data-testid="ai-toggle"
        >
            <span
                className={cn(
                    'size-1.5 rounded-full',
                    busy
                        ? 'animate-pulse bg-amber-500'
                        : enabled
                          ? 'bg-green-500'
                          : 'bg-muted-foreground/40'
                )}
            />
            <Sparkles className="size-3.5" />
            AI 助手
        </Button>
    );
};
