import React, { useEffect, useState } from 'react';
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
    type StatementResult,
} from '@/lib/desktop/desktop-bridge';
import { cleanIpcError } from '@/lib/desktop/connection-profiles';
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
    result?: StatementResult;
}

const resultText: Record<StatementResult['status'], string> = {
    ok: '成功',
    error: '失败',
    skipped: '未执行',
};

export interface SyncToDatabaseDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: string;
    statements: MigrationStatement[];
    databaseType: DatabaseType;
    target: string;
    isProd: boolean;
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
    getConnection,
    onExecuted,
    onAiReview,
}) => {
    const [items, setItems] = useState<ExecItem[]>([]);
    const [confirming, setConfirming] = useState(false);
    const [executing, setExecuting] = useState(false);
    const [message, setMessage] = useState<{ ok: boolean; text: string }>();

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

    const run = async () => {
        if (!desktopBridge) return;
        const chosen = items
            .map((item, index) => ({ item, index }))
            .filter(
                ({ item }) =>
                    item.statement.executable && item.checked && item.sql.trim()
            );
        if (!chosen.length) return;
        setConfirming(false);
        setExecuting(true);
        setMessage(undefined);
        setItems((list) =>
            list.map((item) => ({ ...item, result: undefined }))
        );
        try {
            const connection = await getConnection();
            if (!connection) throw new Error('请先选择连接并填写密码');
            const outcome = await desktopBridge.executeStatements({
                databaseType,
                connection,
                statements: chosen.map(({ item }) => item.sql),
            });
            setItems((list) =>
                list.map((item, index) => {
                    const position = chosen.findIndex((c) => c.index === index);
                    return position >= 0
                        ? { ...item, result: outcome.results[position] }
                        : item;
                })
            );
            const anyOk = outcome.results.some((r) => r.status === 'ok');
            setMessage(
                outcome.failed
                    ? {
                          ok: false,
                          text: outcome.rolledBack
                              ? '执行中断，事务已回滚，数据库没有任何改动。'
                              : '执行中断，出错之前成功的语句已经生效。',
                      }
                    : { ok: true, text: '全部执行成功，已重新扫描差异。' }
            );
            if (anyOk && !outcome.rolledBack) onExecuted();
        } catch (error) {
            setMessage({ ok: false, text: cleanIpcError(error) });
        } finally {
            setExecuting(false);
        }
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
                        可以直接修改，按顺序逐条执行，遇到错误立即停止。
                        {databaseType === DatabaseType.POSTGRESQL
                            ? 'PostgreSQL 在一个事务中执行，任何一条失败都会整体回滚。'
                            : '该数据库的结构变更不能回滚，出错时前面成功的语句会保留。'}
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
                                    disabled={executing}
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
                                        disabled={executing}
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
                    <div className="flex items-center gap-2 rounded-md border border-red-300 bg-red-50 p-2 text-sm text-red-700 dark:bg-red-950">
                        <span className="flex-1">
                            确认在 {target} 上执行 {selected.length} 条语句？
                            {isProd ? (
                                <span className="mt-1 block font-semibold">
                                    这是生产环境连接，请再确认一遍要执行的语句。
                                </span>
                            ) : null}
                        </span>
                        <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            onClick={run}
                        >
                            确认执行
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setConfirming(false)}
                        >
                            取消
                        </Button>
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
                        <Button
                            type="button"
                            variant="destructive"
                            disabled={
                                executing || confirming || !selected.length
                            }
                            onClick={() => setConfirming(true)}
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
