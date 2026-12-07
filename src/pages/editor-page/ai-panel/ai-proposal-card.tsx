import React, { useState } from 'react';
import { Button } from '@/components/button/button';
import { Checkbox } from '@/components/checkbox/checkbox';
import { ToastAction } from '@/components/toast/toast';
import { useToast } from '@/components/toast/use-toast';
import { useChartDB } from '@/hooks/use-chartdb';
import { useHistory } from '@/hooks/use-history';
import { useFocusOn } from '@/hooks/use-focus-on';
import { cn } from '@/lib/utils';
import { applyProposalItems, findTable } from '@/lib/ai/proposal';
import { updateProposal, type ChatProposal } from '@/lib/ai/ai-chat-store';
import { snapshotTables } from '@/lib/ai/memory-consolidation';

const STATUS_LABEL: Record<ChatProposal['status'], string> = {
    pending: '待确认',
    applied: '已应用',
    discarded: '已放弃',
};

const countByKind = (proposal: ChatProposal) => {
    const counts = { create: 0, drop: 0, relation: 0, change: 0 };
    for (const item of proposal.items) {
        const action = item.change.action;
        if (action === 'create_table') counts.create++;
        else if (action === 'drop_table') counts.drop++;
        else if (action.endsWith('_relationship')) counts.relation++;
        else counts.change++;
    }
    return [
        counts.create ? `新增 ${counts.create} 张表` : '',
        counts.drop ? `删除 ${counts.drop} 张表` : '',
        counts.relation ? `${counts.relation} 处关系` : '',
        counts.change ? `${counts.change} 处修改` : '',
    ]
        .filter(Boolean)
        .join(' · ');
};

export const AiProposalCard: React.FC<{
    sessionKey: string;
    proposal: ChatProposal;
}> = ({ sessionKey, proposal }) => {
    const {
        tables,
        relationships,
        databaseType,
        applyDiagramChanges,
        readonly,
    } = useChartDB();
    const { undo } = useHistory();
    const { focusOnTable } = useFocusOn();
    const { toast } = useToast();
    const [expanded, setExpanded] = useState(false);
    const [issues, setIssues] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);

    const selectedItems = proposal.items.filter(
        (item) => proposal.selected[item.id]
    );
    const pending = proposal.status === 'pending';

    const locate = (name: string) => {
        const table = findTable(tables, name);
        if (table) focusOnTable(table.id);
    };

    const apply = async (all: boolean) => {
        const items = all ? proposal.items : selectedItems;
        if (items.length === 0) return;
        const result = applyProposalItems({
            tables,
            relationships,
            items,
            databaseType,
        });
        if (result.issues.length) {
            const label = new Map(proposal.items.map((i) => [i.id, i.label]));
            setIssues(
                result.issues.map((i) => `${label.get(i.itemId)}：${i.message}`)
            );
            setExpanded(true);
            return;
        }
        setBusy(true);
        try {
            await applyDiagramChanges({
                tables: result.tables,
                relationships: result.relationships,
            });
        } finally {
            setBusy(false);
        }
        setIssues([]);
        updateProposal(sessionKey, proposal.id, {
            status: 'applied',
            appliedItemIds: items.map((i) => i.id),
            appliedTables: snapshotTables(
                result.tables,
                result.touchedTableIds,
                databaseType
            ),
        });
        if (result.touchedTableIds[0]) focusOnTable(result.touchedTableIds[0]);
        toast({
            duration: 15000,
            title: `已应用 ${items.length} 项变更`,
            description: '可以按 Ctrl+Z 一步撤销',
            action: (
                <ToastAction
                    altText="撤销"
                    onClick={() => {
                        undo();
                        updateProposal(sessionKey, proposal.id, {
                            status: 'pending',
                            appliedItemIds: [],
                        });
                    }}
                >
                    撤销
                </ToastAction>
            ),
        });
    };

    return (
        <div
            className="rounded-lg border bg-background p-3 text-sm"
            data-testid="ai-proposal"
        >
            <div className="flex items-center gap-2">
                <span className="font-medium">变更提案 #{proposal.number}</span>
                <span
                    className={cn(
                        'ml-auto text-xs',
                        proposal.status === 'applied'
                            ? 'text-primary'
                            : 'text-muted-foreground'
                    )}
                >
                    {STATUS_LABEL[proposal.status]}
                </span>
            </div>
            <div className="mt-1 text-foreground">{proposal.summary}</div>
            <div className="mt-0.5 text-xs text-muted-foreground">
                {countByKind(proposal)}
            </div>

            {expanded || !pending ? (
                <div className="mt-2 flex flex-col gap-1.5">
                    {proposal.items.map((item) => {
                        const applied = proposal.appliedItemIds.includes(
                            item.id
                        );
                        return (
                            <div
                                key={item.id}
                                className="flex items-start gap-2"
                            >
                                {pending ? (
                                    <Checkbox
                                        className="mt-0.5"
                                        checked={!!proposal.selected[item.id]}
                                        onCheckedChange={(v) =>
                                            updateProposal(
                                                sessionKey,
                                                proposal.id,
                                                {
                                                    selected: {
                                                        ...proposal.selected,
                                                        [item.id]: v === true,
                                                    },
                                                }
                                            )
                                        }
                                    />
                                ) : null}
                                <button
                                    type="button"
                                    className={cn(
                                        'min-w-0 flex-1 text-left',
                                        !pending &&
                                            !applied &&
                                            'text-muted-foreground line-through'
                                    )}
                                    title="在画布上定位"
                                    onClick={() => locate(item.tableName)}
                                >
                                    <div className="break-words">
                                        {item.label}
                                    </div>
                                    {item.detail ? (
                                        <div className="break-words text-xs text-muted-foreground">
                                            {item.detail}
                                        </div>
                                    ) : null}
                                </button>
                            </div>
                        );
                    })}
                </div>
            ) : null}

            {issues.length ? (
                <div className="mt-2 rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
                    <div>
                        以下变更无法应用（关系图可能已被修改），可以取消勾选后再试：
                    </div>
                    {issues.map((issue) => (
                        <div key={issue}>· {issue}</div>
                    ))}
                </div>
            ) : null}

            {pending && !readonly ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                    {expanded ? (
                        <Button
                            size="sm"
                            className="h-7"
                            disabled={busy || selectedItems.length === 0}
                            onClick={() => apply(false)}
                        >
                            应用所选（{selectedItems.length}）
                        </Button>
                    ) : (
                        <>
                            <Button
                                size="sm"
                                className="h-7"
                                onClick={() => setExpanded(true)}
                            >
                                预览
                            </Button>
                            <Button
                                size="sm"
                                variant="outline"
                                className="h-7"
                                disabled={busy}
                                onClick={() => apply(true)}
                            >
                                全部应用
                            </Button>
                        </>
                    )}
                    <Button
                        size="sm"
                        variant="ghost"
                        className="h-7"
                        onClick={() =>
                            expanded
                                ? setExpanded(false)
                                : updateProposal(sessionKey, proposal.id, {
                                      status: 'discarded',
                                  })
                        }
                    >
                        {expanded ? '收起' : '放弃'}
                    </Button>
                </div>
            ) : null}

            {!pending && !readonly ? (
                <div className="mt-2 flex items-center gap-2">
                    <Button
                        size="sm"
                        variant="ghost"
                        className="h-7"
                        title={
                            proposal.status === 'applied'
                                ? '用 Ctrl+Z 撤销后，可以重新勾选并应用'
                                : '恢复为待确认'
                        }
                        onClick={() => {
                            setIssues([]);
                            setExpanded(true);
                            updateProposal(sessionKey, proposal.id, {
                                status: 'pending',
                                appliedItemIds: [],
                            });
                        }}
                    >
                        重新打开
                    </Button>
                </div>
            ) : null}
        </div>
    );
};
