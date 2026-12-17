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
import { Checkbox } from '@/components/checkbox/checkbox';
import { Spinner } from '@/components/spinner/spinner';
import { Textarea } from '@/components/textarea/textarea';
import { DatabaseType } from '@/lib/domain/database-type';
import {
    desktopBridge,
    type DatabaseConnection,
    type WriteConfirm,
    type WriteEstimates,
    type WritePlan,
    type WriteStatementResult,
} from '@/lib/desktop/desktop-bridge';
import { cleanIpcError } from '@/lib/desktop/connection-profiles';
import {
    writeConfirmReady,
    writeOutcomeText,
} from '@/lib/desktop/write-outcome';
import { WritePlanPanel } from '@/dialogs/write-confirm/write-plan-panel';
import {
    renderStatement,
    riskLevelText,
    type MigrationRisk,
    type MigrationStatement,
} from '@/lib/desktop/schema-compare';
import { cn } from '@/lib/utils';

interface ExecItem {
    statement: MigrationStatement;
    sql: string;
    checked: boolean;
    result?: ItemResult;
}

interface ItemResult {
    status: WriteStatementResult['status'];
    ms?: number;
    error?: string;
}

const resultText: Record<ItemResult['status'], string> = {
    ok: '成功',
    error: '失败',
    skipped: '未执行',
    rolledBack: '已回滚',
};

/** 一项里可能有多条语句：有出错的算出错，其次已回滚、未执行。 */
const itemResultOf = (results: WriteStatementResult[]): ItemResult => {
    const status =
        (['error', 'rolledBack', 'skipped'] as const).find((s) =>
            results.some((r) => r.status === s)
        ) ?? 'ok';
    const timed = results.filter((r) => r.ms !== undefined);
    return {
        status,
        ms: timed.length
            ? timed.reduce((sum, r) => sum + (r.ms ?? 0), 0)
            : undefined,
        error: results.find((r) => r.error)?.error,
    };
};

export interface SyncToDatabaseDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: string;
    statements: MigrationStatement[];
    databaseType: DatabaseType;
    target: string;
    isProd: boolean;
    /** 生产连接执行前要输入的连接名 */
    connectionName: string;
    getConnection: () => Promise<DatabaseConnection | null>;
    /** Called after a run that changed the database */
    onExecuted: () => void;
    /** Hands the statements to the AI assistant for a risk review */
    onAiReview?: (statements: MigrationStatement[]) => void;
}

const RiskList: React.FC<{ risks?: MigrationRisk[] }> = ({ risks }) =>
    risks?.length ? (
        <div className="flex flex-col gap-0.5">
            {risks.map((risk, index) => (
                <div key={index} className="flex items-start gap-1.5 text-xs">
                    <span
                        className={cn(
                            'shrink-0 rounded px-1 py-px text-[10px] font-medium',
                            risk.level === 'high'
                                ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                                : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                        )}
                    >
                        {riskLevelText[risk.level]}
                    </span>
                    <span
                        className={
                            risk.level === 'high'
                                ? 'text-red-700 dark:text-red-300'
                                : 'text-muted-foreground'
                        }
                    >
                        {risk.text}
                    </span>
                </div>
            ))}
        </div>
    ) : null;

export const SyncToDatabaseDialog: React.FC<SyncToDatabaseDialogProps> = ({
    open,
    onOpenChange,
    title,
    statements,
    databaseType,
    target,
    isProd,
    connectionName,
    getConnection,
    onExecuted,
    onAiReview,
}) => {
    const [items, setItems] = useState<ExecItem[]>([]);
    const [confirming, setConfirming] = useState(false);
    const [executing, setExecuting] = useState(false);
    const [message, setMessage] = useState<{ ok: boolean; text: string }>();
    const [planState, setPlanState] = useState<{
        plan?: WritePlan;
        estimates?: WriteEstimates;
        estimating?: boolean;
        error?: string;
    }>({});
    const [confirmValue, setConfirmValue] = useState<WriteConfirm>({});
    const requestId = useRef<string>();
    const prod = isProd ? { name: connectionName } : undefined;

    useEffect(() => {
        if (!open) return;
        setItems(
            statements.map((statement) => ({
                statement,
                sql: statement.sql,
                checked: statement.executable,
            }))
        );
        setConfirming(false);
        setMessage(undefined);
    }, [open, statements]);

    const executable = items.filter((item) => item.statement.executable);
    const notExecutable = items.filter((item) => !item.statement.executable);
    const selected = executable.filter(
        (item) => item.checked && item.sql.trim()
    );
    const riskCount = (level: MigrationRisk['level']) =>
        selected.filter((item) =>
            item.statement.risks?.some((risk) => risk.level === level)
        ).length;
    const highCount = riskCount('high');
    const mediumCount = riskCount('medium');

    const update = (index: number, patch: Partial<ExecItem>) =>
        setItems((list) =>
            list.map((item, i) => (i === index ? { ...item, ...patch } : item))
        );

    const chosenItems = () =>
        items
            .map((item, index) => ({ item, index }))
            .filter(
                ({ item }) =>
                    item.statement.executable && item.checked && item.sql.trim()
            );

    const openConfirm = async () => {
        const write = desktopBridge?.write;
        const chosen = chosenItems();
        if (!write || !chosen.length) return;
        const sqls = chosen.map(({ item }) => item.sql);
        setConfirming(true);
        setConfirmValue({});
        setMessage(undefined);
        setPlanState({});
        try {
            const plan = await write.plan({
                databaseType,
                statements: sqls,
                forbidDrop: true,
            });
            const dml = plan.statements.some((s) => s.kind === 'dml');
            setPlanState({ plan, estimating: dml });
            if (!dml) return;
            const connection = await getConnection();
            const estimates = connection
                ? await write
                      .estimate({ databaseType, connection, statements: sqls })
                      .catch(() => ({}))
                : {};
            setPlanState({ plan, estimates });
        } catch (error) {
            setPlanState({ error: cleanIpcError(error) });
        }
    };

    const run = async () => {
        const write = desktopBridge?.write;
        const chosen = chosenItems();
        if (!write || !chosen.length) return;
        setConfirming(false);
        setExecuting(true);
        setMessage(undefined);
        setItems((list) =>
            list.map((item) => ({ ...item, result: undefined }))
        );
        const id = crypto.randomUUID();
        requestId.current = id;
        try {
            const connection = await getConnection();
            if (!connection) throw new Error('请先选择连接并填写密码');
            const outcome = await write.execute({
                requestId: id,
                databaseType,
                connection,
                guard: {
                    env: isProd ? 'prod' : 'test',
                    readOnly: false,
                    name: connectionName,
                },
                confirm: confirmValue,
                statements: chosen.map(({ item }) => item.sql),
                forbidDrop: true,
            });
            setItems((list) =>
                list.map((item, index) => {
                    const position = chosen.findIndex((c) => c.index === index);
                    if (position < 0) return item;
                    const mine = outcome.results.filter(
                        (_, i) =>
                            outcome.plan.statements[i]?.source === position
                    );
                    return mine.length
                        ? { ...item, result: itemResultOf(mine) }
                        : item;
                })
            );
            setMessage(
                outcome.failed
                    ? { ok: false, text: `${writeOutcomeText(outcome)}。` }
                    : {
                          ok: true,
                          text: `${writeOutcomeText(outcome)}，已重新扫描差异。`,
                      }
            );
            if (outcome.effective) onExecuted();
        } catch (error) {
            setMessage({ ok: false, text: cleanIpcError(error) });
        } finally {
            requestId.current = undefined;
            setExecuting(false);
        }
    };

    const cancelRun = () => {
        const id = requestId.current;
        if (id) void desktopBridge?.write?.cancel({ requestId: id });
    };

    return (
        <Dialog open={open} onOpenChange={(o) => !executing && onOpenChange(o)}>
            <DialogContent
                className="flex h-[80vh] w-[min(1000px,92vw)] max-w-none flex-col gap-3"
                showClose
                onInteractOutside={(e) => e.preventDefault()}
            >
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>
                        目标：{target}。勾选要执行的语句，SQL
                        可以直接修改，按顺序执行，遇到错误立即停止。
                        {databaseType === DatabaseType.POSTGRESQL
                            ? 'PostgreSQL 在一个事务中执行，任何一条失败都会整体回滚。'
                            : '执行前会列出执行方案：哪些语句在事务里、出错时能否回滚。'}
                    </DialogDescription>
                </DialogHeader>

                {highCount || mediumCount ? (
                    <div
                        className={cn(
                            'rounded-md border px-3 py-2 text-sm',
                            highCount
                                ? 'border-red-300 bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300'
                                : 'border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                        )}
                    >
                        选中的语句里
                        {highCount ? ` ${highCount} 条有高风险` : ''}
                        {highCount && mediumCount ? '，' : ''}
                        {mediumCount ? ` ${mediumCount} 条需要注意` : ''}
                        。风险由本地规则判断，执行前请逐条核对
                        {onAiReview ? '，也可以让 AI 逐条解释影响' : ''}。
                    </div>
                ) : null}

                <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1">
                    {executable.length === 0 ? (
                        <div className="text-sm text-muted-foreground">
                            没有可以执行到数据库的语句。
                        </div>
                    ) : null}
                    {items.map((item, index) =>
                        item.statement.executable ? (
                            <div
                                key={index}
                                className="flex gap-2 rounded-md border p-2"
                                data-statement
                            >
                                <Checkbox
                                    className="mt-1"
                                    checked={item.checked}
                                    disabled={executing || confirming}
                                    onCheckedChange={(v) =>
                                        update(index, { checked: v === true })
                                    }
                                />
                                <div className="flex min-w-0 flex-1 flex-col gap-1">
                                    <div className="flex items-center gap-2 text-xs">
                                        <span className="font-medium">
                                            {item.statement.table}
                                        </span>
                                        {item.statement.note ? (
                                            <span className="truncate text-muted-foreground">
                                                {item.statement.note.replace(
                                                    /\n/g,
                                                    '；'
                                                )}
                                            </span>
                                        ) : null}
                                        {item.result ? (
                                            <span
                                                className={
                                                    item.result.status === 'ok'
                                                        ? 'ml-auto shrink-0 text-green-600'
                                                        : item.result.status ===
                                                            'error'
                                                          ? 'ml-auto shrink-0 text-red-600'
                                                          : 'ml-auto shrink-0 text-muted-foreground'
                                                }
                                                data-testid="sync-result"
                                                data-status={item.result.status}
                                            >
                                                {resultText[item.result.status]}
                                                {item.result.ms !== undefined
                                                    ? `（${item.result.ms} 毫秒）`
                                                    : ''}
                                            </span>
                                        ) : null}
                                    </div>
                                    <RiskList risks={item.statement.risks} />
                                    <Textarea
                                        className="min-h-0 font-mono text-xs"
                                        rows={Math.min(
                                            10,
                                            item.sql.split('\n').length
                                        )}
                                        value={item.sql}
                                        disabled={executing || confirming}
                                        onChange={(e) =>
                                            update(index, {
                                                sql: e.target.value,
                                            })
                                        }
                                    />
                                    {item.result?.error ? (
                                        <div className="break-all text-xs text-red-600">
                                            {item.result.error}
                                        </div>
                                    ) : null}
                                </div>
                            </div>
                        ) : null
                    )}
                    {notExecutable.length ? (
                        <div className="flex flex-col gap-1 rounded-md border border-dashed p-2">
                            <div className="text-xs text-muted-foreground">
                                以下 {notExecutable.length} 项不会执行（DROP
                                或需要手动处理），仅供参考：
                            </div>
                            <pre className="whitespace-pre-wrap break-all font-mono text-xs text-muted-foreground">
                                {notExecutable
                                    .map((item) =>
                                        renderStatement(item.statement)
                                    )
                                    .join('\n')}
                            </pre>
                        </div>
                    ) : null}
                </div>

                {confirming ? (
                    <div
                        className="flex max-h-[45%] shrink-0 flex-col gap-2 overflow-y-auto rounded-md border border-red-300 p-2 text-sm"
                        data-testid="sync-confirm"
                    >
                        <div className="font-medium text-red-700 dark:text-red-300">
                            确认在 {target} 上执行 {selected.length} 条语句？
                        </div>
                        <WritePlanPanel
                            plan={planState.plan}
                            estimates={planState.estimates}
                            estimating={planState.estimating}
                            error={planState.error}
                            prod={prod}
                            value={confirmValue}
                            onChange={setConfirmValue}
                        />
                        <div className="flex justify-end gap-2">
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => setConfirming(false)}
                            >
                                取消
                            </Button>
                            <Button
                                type="button"
                                size="sm"
                                variant="destructive"
                                disabled={
                                    !writeConfirmReady(
                                        planState.plan,
                                        confirmValue,
                                        prod
                                    )
                                }
                                onClick={run}
                                data-testid="sync-confirm-run"
                            >
                                确认执行
                            </Button>
                        </div>
                    </div>
                ) : null}

                <DialogFooter className="items-center sm:justify-between">
                    <div
                        className={
                            message?.ok
                                ? 'text-sm text-green-600'
                                : 'break-all text-sm text-red-600'
                        }
                    >
                        {message?.text}
                    </div>
                    <div className="flex gap-2">
                        {onAiReview ? (
                            <Button
                                type="button"
                                variant="outline"
                                disabled={executing || !items.length}
                                onClick={() =>
                                    onAiReview(
                                        items.map((item) => ({
                                            ...item.statement,
                                            sql: item.sql,
                                        }))
                                    )
                                }
                            >
                                AI 风险审查
                            </Button>
                        ) : null}
                        <Button
                            type="button"
                            variant="secondary"
                            disabled={executing}
                            onClick={() => onOpenChange(false)}
                        >
                            关闭
                        </Button>
                        {executing ? (
                            <Button
                                type="button"
                                variant="outline"
                                onClick={cancelRun}
                            >
                                取消执行
                            </Button>
                        ) : null}
                        <Button
                            type="button"
                            variant="destructive"
                            disabled={
                                executing || confirming || !selected.length
                            }
                            onClick={() => void openConfirm()}
                        >
                            {executing ? (
                                <Spinner size="small" />
                            ) : (
                                `执行选中的 ${selected.length} 条语句`
                            )}
                        </Button>
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};
