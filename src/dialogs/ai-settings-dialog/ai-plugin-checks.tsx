import React from 'react';
import { CircleAlert, CircleCheck, CircleMinus, CircleX } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { AiPluginCheck } from '@/lib/ai/ai-bridge';

const ICON: Record<AiPluginCheck['status'], React.ReactNode> = {
    pass: <CircleCheck className="size-3.5 text-green-600" />,
    warn: <CircleAlert className="size-3.5 text-amber-600" />,
    fail: <CircleX className="size-3.5 text-destructive" />,
    skip: <CircleMinus className="size-3.5 text-muted-foreground" />,
};

export const AiPluginChecks: React.FC<{
    checks: AiPluginCheck[];
    className?: string;
}> = ({ checks, className }) => (
    <div className={cn('flex flex-col gap-1 text-xs', className)}>
        {checks.map((check) => (
            <div key={check.id} className="flex items-start gap-1.5">
                <span className="mt-px shrink-0">{ICON[check.status]}</span>
                <div className="min-w-0">
                    <span className="font-medium">{check.label}</span>
                    <span className="text-muted-foreground">
                        ：{check.detail}
                    </span>
                    {check.reasons?.length ? (
                        <ul className="mt-0.5 list-disc pl-4 text-muted-foreground">
                            {check.reasons.map((reason, i) => (
                                <li key={i} className="break-all">
                                    {reason}
                                </li>
                            ))}
                        </ul>
                    ) : null}
                </div>
            </div>
        ))}
    </div>
);
