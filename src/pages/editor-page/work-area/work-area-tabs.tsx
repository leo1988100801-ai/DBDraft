import React, { useEffect, useRef, useState } from 'react';
import { Lock, Network, Plus, SquareTerminal, Table2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useChartDB } from '@/hooks/use-chartdb';
import { useConnectionProfiles } from '@/lib/desktop/connection-profiles';
import { toProjectConnection } from '@/lib/desktop/project/project-file';
import {
    connectionEnvLabel,
    connectionEnvStyle,
} from '@/lib/desktop/connection-env';
import {
    DIAGRAM_TAB,
    activateTab,
    closeTab,
    openTab,
    renameTab,
    type QueryTab,
} from '@/lib/desktop/query/query-tabs-store';
import { confirmDiscardEdits } from '@/lib/desktop/query/table-edit-store';
import {
    confirmPendingTransactions,
    pendingTabIds,
    useTabTransaction,
} from '@/lib/desktop/query/query-tx-store';
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from '@/components/tooltip/tooltip';

interface TabButtonProps {
    active: boolean;
    icon: React.ReactNode;
    title: string;
    onSelect: () => void;
    onClose?: () => void;
    onRename?: (title: string) => void;
    /** 连接环境的颜色（标签顶部的色条）。 */
    envColor?: string;
    readOnly?: boolean;
    hint?: string;
    /** 查询标签的编号，用来显示有没有未提交的修改。 */
    queryTabId?: string;
}

const TabButton: React.FC<TabButtonProps> = ({
    active,
    icon,
    title,
    envColor,
    readOnly,
    hint,
    queryTabId,
    onSelect,
    onClose,
    onRename,
}) => {
    const pending = !!useTabTransaction(queryTabId ?? '')?.open;
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(title);
    const inputRef = useRef<HTMLInputElement>(null);
    const tabRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (editing) inputRef.current?.select();
    }, [editing]);

    // 新开或切到的标签在标签栏外面时滚进来。
    useEffect(() => {
        if (active) tabRef.current?.scrollIntoView({ block: 'nearest' });
    }, [active]);

    const commit = () => {
        setEditing(false);
        if (draft.trim() && draft !== title) onRename?.(draft);
    };

    return (
        <div
            ref={tabRef}
            role="tab"
            aria-selected={active}
            title={hint ? `${title}\n${hint}` : title}
            className={cn(
                'group relative flex h-full max-w-48 shrink-0 cursor-pointer select-none items-center gap-1.5 border-r px-3 text-sm',
                active
                    ? 'bg-background text-foreground'
                    : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
            )}
            onClick={onSelect}
            onMouseDown={(e) => {
                // 中键关闭标签。
                if (e.button === 1 && onClose) {
                    e.preventDefault();
                    onClose();
                }
            }}
            onDoubleClick={() => {
                if (!onRename) return;
                setDraft(title);
                setEditing(true);
            }}
        >
            {envColor ? (
                <span
                    className={cn(
                        'absolute inset-x-0 top-0',
                        active ? 'h-1' : 'h-0.5',
                        envColor
                    )}
                />
            ) : active ? (
                <span className="absolute inset-x-0 top-0 h-0.5 bg-primary" />
            ) : null}
            <span className="shrink-0 [&>svg]:size-3.5">{icon}</span>
            {editing ? (
                <input
                    ref={inputRef}
                    value={draft}
                    maxLength={60}
                    className="w-28 rounded-sm border bg-background px-1 text-sm outline-none focus:ring-1 focus:ring-ring"
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={commit}
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') commit();
                        if (e.key === 'Escape') setEditing(false);
                    }}
                />
            ) : (
                <span className="truncate">{title}</span>
            )}
            {readOnly ? (
                <Lock
                    aria-label="只读"
                    className="size-3 shrink-0 text-muted-foreground"
                />
            ) : null}
            {pending ? (
                <span
                    aria-label="有未提交的修改"
                    title="有未提交的修改"
                    data-testid="tab-pending-tx"
                    className="size-2 shrink-0 rounded-full bg-amber-500"
                />
            ) : null}
            {onClose ? (
                <button
                    type="button"
                    aria-label="关闭标签"
                    className={cn(
                        'ml-0.5 rounded-sm p-0.5 hover:bg-muted-foreground/20',
                        active ? 'visible' : 'invisible group-hover:visible'
                    )}
                    onClick={(e) => {
                        e.stopPropagation();
                        onClose();
                    }}
                >
                    <X className="size-3" />
                </button>
            ) : null}
        </div>
    );
};

export interface WorkAreaTabsProps {
    tabs: QueryTab[];
    activeId: string;
}

export const WorkAreaTabs: React.FC<WorkAreaTabsProps> = ({
    tabs,
    activeId,
}) => {
    const { databaseType } = useChartDB();
    const profiles = useConnectionProfiles(databaseType);
    const connectionOf = (tab: QueryTab) => {
        const profile = profiles.find((p) => p.id === tab.connectionId);
        return profile ? toProjectConnection(profile) : undefined;
    };
    return (
        <div
            role="tablist"
            className="flex h-9 shrink-0 items-stretch overflow-x-auto border-b bg-muted/40 [scrollbar-width:thin]"
        >
            <TabButton
                active={activeId === DIAGRAM_TAB}
                icon={<Network />}
                title="关系图"
                onSelect={() => activateTab(DIAGRAM_TAB)}
            />
            {tabs.map((tab) => {
                const connection = connectionOf(tab);
                return (
                    <TabButton
                        key={tab.id}
                        active={activeId === tab.id}
                        icon={
                            tab.kind === 'table' ? (
                                <Table2 />
                            ) : (
                                <SquareTerminal />
                            )
                        }
                        title={tab.title}
                        envColor={
                            connection
                                ? connectionEnvStyle[connection.env].badge
                                : undefined
                        }
                        readOnly={connection?.readOnly}
                        queryTabId={tab.id}
                        hint={[
                            connection
                                ? `${connection.name}（${connectionEnvLabel[connection.env]}${connection.readOnly ? '，只读' : ''}）`
                                : '未选连接',
                            tab.filePath ? `文件：${tab.filePath}` : '',
                        ]
                            .filter(Boolean)
                            .join('\n')}
                        onSelect={() => activateTab(tab.id)}
                        onClose={() =>
                            void confirmDiscardEdits([tab.id], '关闭标签')
                                .then(
                                    (ok) =>
                                        ok &&
                                        confirmPendingTransactions(
                                            pendingTabIds([tab.id]),
                                            '关闭标签'
                                        )
                                )
                                .then((ok) => ok && closeTab(tab.id))
                        }
                        onRename={(title) => renameTab(tab.id, title)}
                    />
                );
            })}
            <Tooltip>
                <TooltipTrigger asChild>
                    <button
                        type="button"
                        aria-label="新建查询"
                        className="flex shrink-0 items-center px-2.5 text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                        onClick={() => openTab()}
                    >
                        <Plus className="size-4" />
                    </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">新建查询</TooltipContent>
            </Tooltip>
        </div>
    );
};
