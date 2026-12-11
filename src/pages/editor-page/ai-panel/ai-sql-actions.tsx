import React, { useState } from 'react';
import { Check, Copy, SquarePlus, TextCursorInput } from 'lucide-react';
import { useToast } from '@/components/toast/use-toast';
import {
    insertSqlIntoTab,
    openTab,
    sqlTargetTab,
    useQueryTabs,
} from '@/lib/desktop/query/query-tabs-store';

const ActionButton: React.FC<{
    label: string;
    onClick: () => void;
    children: React.ReactNode;
}> = ({ label, onClick, children }) => (
    <button
        type="button"
        title={label}
        aria-label={label}
        className="flex items-center gap-1 rounded-sm px-1 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground [&>svg]:size-3"
        onClick={onClick}
    >
        {children}
    </button>
);

/** AI 回复里 SQL 代码块上方的操作：复制、插到查询标签、新开查询标签。只填入，不执行。 */
export const AiSqlActions: React.FC<{ sql: string }> = ({ sql }) => {
    const { toast } = useToast();
    const tabs = useQueryTabs();
    const [copied, setCopied] = useState(false);
    const target = sqlTargetTab(tabs);

    const copy = () => {
        void navigator.clipboard.writeText(sql).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        });
    };

    const openNew = () => {
        const id = openTab({
            connectionId: target?.connectionId,
            database: target?.database,
            sql: `${sql}\n`,
        });
        if (!id) {
            toast({
                title: '无法新开查询标签',
                description: '标签已经很多了，请先关闭一些',
                variant: 'destructive',
            });
        }
    };

    return (
        <div
            className="flex items-center justify-end gap-0.5 border-b border-border/60 px-1 py-0.5"
            data-testid="ai-sql-actions"
        >
            <ActionButton label="复制" onClick={copy}>
                {copied ? <Check /> : <Copy />}
                {copied ? '已复制' : '复制'}
            </ActionButton>
            {tabs.projectId ? (
                <>
                    {target ? (
                        <ActionButton
                            label={`插入到「${target.title}」的光标处，不执行`}
                            onClick={() => insertSqlIntoTab(target.id, sql)}
                        >
                            <TextCursorInput />
                            插入到{target.title}
                        </ActionButton>
                    ) : null}
                    <ActionButton
                        label="在新的查询标签中打开，不执行"
                        onClick={openNew}
                    >
                        <SquarePlus />
                        新开查询标签
                    </ActionButton>
                </>
            ) : null}
        </div>
    );
};
