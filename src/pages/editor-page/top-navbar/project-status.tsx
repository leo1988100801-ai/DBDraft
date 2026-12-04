import React from 'react';
import { AlertCircle, Check, FolderOpen, Loader2, Save } from 'lucide-react';
import { Badge } from '@/components/badge/badge';
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from '@/components/tooltip/tooltip';
import {
    saveProjectNow,
    useProject,
} from '@/lib/desktop/project/project-store';
import { cn, getOperatingSystem } from '@/lib/utils';

const statusText = {
    saved: '已保存',
    dirty: '未保存',
    saving: '保存中...',
    error: '保存失败',
} as const;

export const ProjectStatus: React.FC = () => {
    const project = useProject();
    if (!project) return null;

    const { status } = project;
    const Icon =
        status === 'saving'
            ? Loader2
            : status === 'error'
              ? AlertCircle
              : status === 'dirty'
                ? Save
                : Check;

    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <button
                    type="button"
                    data-project-status={status}
                    onClick={() => saveProjectNow().catch(() => undefined)}
                >
                    <Badge
                        variant={
                            status === 'error' ? 'destructive' : 'secondary'
                        }
                        className="flex max-w-[360px] gap-1.5 whitespace-nowrap"
                    >
                        <FolderOpen size={14} className="shrink-0" />
                        <span className="truncate">{project.project.name}</span>
                        <span className="text-muted-foreground">·</span>
                        <Icon
                            size={14}
                            className={cn(
                                'shrink-0',
                                status === 'saving' && 'animate-spin'
                            )}
                        />
                        <span>{statusText[status]}</span>
                    </Badge>
                </button>
            </TooltipTrigger>
            <TooltipContent className="max-w-[480px]">
                <div className="break-all">{project.path}</div>
                {project.error ? (
                    <div className="text-destructive">{project.error}</div>
                ) : project.lastSavedAt ? (
                    <div className="text-muted-foreground">
                        上次保存：
                        {new Date(project.lastSavedAt).toLocaleString()}（
                        {getOperatingSystem() === 'mac' ? '⌘S' : 'Ctrl+S'}{' '}
                        立即保存）
                    </div>
                ) : null}
            </TooltipContent>
        </Tooltip>
    );
};
