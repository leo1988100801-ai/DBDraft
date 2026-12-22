import React, { useEffect, useRef, useState } from 'react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/dialog/dialog';
import { Button } from '@/components/button/button';
import { Spinner } from '@/components/spinner/spinner';
import { WritePlanPanel } from '@/dialogs/write-confirm/write-plan-panel';
import {
    desktopBridge,
    type DatabaseConnection,
    type TableEditChanges,
    type WriteConfirm,
    type WriteOutcome,
    type WritePlan,
} from '@/lib/desktop/desktop-bridge';
import type { DatabaseType } from '@/lib/domain/database-type';
import { cleanIpcError } from '@/lib/desktop/connection-profiles';
import {
    writeConfirmReady,
    writeOutcomeText,
} from '@/lib/desktop/write-outcome';

export interface TableEditConfirmProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    databaseType: DatabaseType;
    connection: DatabaseConnection;
    table: { database?: string; schema?: string; name: string };
    changes: TableEditChanges;
    /** 连接设置：环境、只读、名字 */
    guard: { env: string; readOnly: boolean; name: string };
    summary: string;
    onCommitted: () => void;
}

/** 失败时的说明：哪条语句、为什么，以及有没有回滚。 */
const failureText = (outcome: WriteOutcome) => {
    const failed = outcome.results.find((r) => r.status === 'error');
    return [writeOutcomeText(outcome), failed?.error]
        .filter(Boolean)
        .join('：');
};

/** 提交表数据修改前预览语句和执行方案，确认后执行。 */
export const TableEditConfirm: React.FC<TableEditConfirmProps> = ({
    open,
    onOpenChange,
    databaseType,
    connection,
    table,
    changes,
    guard,
    summary,
    onCommitted,
}) => {
    const [plan, setPlan] = useState<WritePlan>();
    const [statements, setStatements] = useState<string[]>([]);
    const [error, setError] = useState<string>();
    const [result, setResult] = useState<string>();
    const [running, setRunning] = useState(false);
    const [confirm, setConfirm] = useState<WriteConfirm>({});
    const [showSql, setShowSql] = useState(false);
    const requestId = useRef<string>();
    const prod = guard.env === 'prod' ? { name: guard.name } : undefined;

    useEffect(() => {
        if (!open) return;
        setPlan(undefined);
        setStatements([]);
        setError(undefined);
        setResult(undefined);
        setConfirm({});
        setShowSql(false);
        const bridge = desktopBridge?.tableEdit;
        if (!bridge) {
            setError('只有桌面版可以编辑表数据');
            return;
        }
        let stale = false;
        bridge
            .preview({ databaseType, connection, table, changes })
            .then((out) => {
                if (stale) return;
                setPlan(out.plan);
                setStatements(out.statements);
            })
            .catch((e) => !stale && setError(cleanIpcError(e)));
        return () => {
            stale = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const run = async () => {
        const bridge = desktopBridge?.tableEdit;
        if (!bridge) return;
        const id = crypto.randomUUID();
        requestId.current = id;
        setRunning(true);
        setResult(undefined);
        try {
            const outcome = await bridge.execute({
                requestId: id,
                databaseType,
                connection,
                guard,
                confirm,
                table,
                changes,
            });
            if (outcome.failed) {
                setResult(failureText(outcome));
            } else {
                onCommitted();
                onOpenChange(false);
            }
        } catch (e) {
            setResult(cleanIpcError(e));
        } finally {
            requestId.current = undefined;
            setRunning(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={(o) => !running && onOpenChange(o)}>
            <DialogContent
                className="flex max-h-[85vh] w-[min(860px,92vw)] max-w-none flex-col gap-3"
                showClose
                onInteractOutside={(e) => e.preventDefault()}
                data-testid="table-edit-confirm"
            >
                <DialogHeader>
                    <DialogTitle>提交表数据修改</DialogTitle>
                    <DialogDescription>
                        {summary}。在 {guard.name}{' '}
                        上执行下面的语句，每条按键定位一行， 任何一条影响的不是
                        1 行（数据已被别人修改或删除）都会整体回滚。
                    </DialogDescription>
                </DialogHeader>
                <div className="min-h-0 flex-1 overflow-y-auto pr-1">
                    <WritePlanPanel
                        plan={plan}
                        error={error}
                        prod={prod}
                        value={confirm}
                        onChange={setConfirm}
                        disabled={running}
                        expectOne
                    />
                    {statements.length ? (
                        <div className="mt-2 text-xs">
                            <button
                                type="button"
                                className="text-muted-foreground underline"
                                onClick={() => setShowSql((v) => !v)}
                            >
                                {showSql ? '收起完整 SQL' : '查看完整 SQL'}
                            </button>
                            {showSql ? (
                                <pre
                                    className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-md border bg-muted/40 p-2 font-mono"
                                    data-testid="table-edit-sql"
                                >
                                    {statements.map((s) => `${s};`).join('\n')}
                                </pre>
                            ) : null}
                        </div>
                    ) : null}
                </div>
                {result ? (
                    <div
                        className="whitespace-pre-wrap break-all rounded-md border border-red-300 bg-red-50 px-2 py-1.5 text-sm text-red-700 dark:bg-red-950 dark:text-red-300"
                        data-testid="table-edit-error"
                    >
                        {result}
                    </div>
                ) : null}
                <DialogFooter>
                    <Button
                        variant="outline"
                        disabled={running}
                        onClick={() => onOpenChange(false)}
                    >
                        取消
                    </Button>
                    <Button
                        variant="destructive"
                        disabled={
                            running || !writeConfirmReady(plan, confirm, prod)
                        }
                        onClick={run}
                        data-testid="table-edit-run"
                    >
                        {running ? <Spinner size="small" /> : null}
                        确认提交
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};
