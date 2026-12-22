import React, { useEffect } from 'react';
import { useBlocker } from 'react-router-dom';
import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/alert-dialog/alert-dialog';
import { Button } from '@/components/button/button';
import { useToast } from '@/components/toast/use-toast';
import { desktopBridge } from '@/lib/desktop/desktop-bridge';
import {
    useQueryTabs,
    type QueryTab,
} from '@/lib/desktop/query/query-tabs-store';
import {
    answerTransactionConfirm,
    confirmPendingTransactions,
    getTabTransaction,
    onTransactionNotice,
    pendingTabIds,
    setTabTransaction,
    useTransactionConfirm,
} from '@/lib/desktop/query/query-tx-store';
import {
    answerDiscardConfirm,
    confirmDiscardEdits,
    editedTabIds,
    useDiscardConfirm,
} from '@/lib/desktop/query/table-edit-store';

const titleOf = (tabs: QueryTab[], id: string) =>
    tabs.find((t) => t.id === id)?.title ?? '查询';

/** 有未提交修改时的确认框；离开项目、关闭窗口前的检查和会话空闲提醒也在这里。 */
export const PendingTransactions: React.FC = () => {
    const { tabs } = useQueryTabs();
    const confirm = useTransactionConfirm();
    const discard = useDiscardConfirm();
    const { toast } = useToast();
    const tabsRef = React.useRef(tabs);
    tabsRef.current = tabs;

    // 返回项目列表、打开别的项目。
    const blocker = useBlocker(({ currentLocation, nextLocation }) => {
        const ids = tabsRef.current.map((t) => t.id);
        return (
            currentLocation.pathname !== nextLocation.pathname &&
            (pendingTabIds(ids).length > 0 || editedTabIds(ids).length > 0)
        );
    });
    const blockerRef = React.useRef(blocker);
    blockerRef.current = blocker;
    useEffect(() => {
        if (blocker.state !== 'blocked') return;
        const ids = tabsRef.current.map((t) => t.id);
        void confirmDiscardEdits(ids, '离开项目')
            .then(
                (ok) =>
                    ok &&
                    confirmPendingTransactions(pendingTabIds(ids), '离开项目')
            )
            .then((proceed) =>
                proceed
                    ? blockerRef.current.proceed?.()
                    : blockerRef.current.reset?.()
            );
    }, [blocker.state]);

    // 关闭窗口、退出程序：以主进程记录的为准。
    useEffect(() => {
        const bridge = desktopBridge?.query;
        bridge?.setTransactionsCloseHandler?.((ids) => {
            ids.forEach((id) => {
                if (!getTabTransaction(id)?.open) {
                    setTabTransaction(id, { open: true });
                }
            });
            return confirmPendingTransactions(ids, '关闭窗口');
        });
        return () => bridge?.setTransactionsCloseHandler?.(null);
    }, []);

    // 用户这时多半不在电脑前，提示一直留着，等用户自己关。
    useEffect(
        () =>
            onTransactionNotice(({ tabId, kind }) => {
                const title = titleOf(tabsRef.current, tabId);
                toast(
                    kind === 'idle-warning'
                        ? {
                              title: `「${title}」有未提交的修改`,
                              description:
                                  '已空闲 25 分钟，再过 5 分钟会话会释放，未提交的修改会回滚。请提交或回滚。',
                              duration: Infinity,
                          }
                        : {
                              title: `「${title}」的会话已释放`,
                              description:
                                  '空闲超过 30 分钟，会话已释放，未提交的修改已回滚。',
                              variant: 'destructive',
                              duration: Infinity,
                          }
                );
            }),
        [toast]
    );

    const names = (confirm?.tabIds ?? []).map((id) => titleOf(tabs, id));
    const failed = (confirm?.tabIds ?? []).filter(
        (id) => getTabTransaction(id)?.failed
    );
    const nothingLeft = !!confirm && confirm.tabIds.length === 0;

    return (
        <>
            <AlertDialog
                open={!!discard}
                onOpenChange={(open) => !open && answerDiscardConfirm(false)}
            >
                <AlertDialogContent data-testid="pending-edits-dialog">
                    <AlertDialogHeader>
                        <AlertDialogTitle>
                            表数据有没提交的修改
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                            {(discard?.tabIds ?? [])
                                .map((id) => `「${titleOf(tabs, id)}」`)
                                .join('、')}
                            里改过的数据还没提交。{discard?.action}
                            会放弃这些修改，确定吗？
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => answerDiscardConfirm(false)}
                            data-testid="pending-edits-cancel"
                        >
                            取消
                        </Button>
                        <Button
                            variant="destructive"
                            onClick={() => answerDiscardConfirm(true)}
                            data-testid="pending-edits-discard"
                        >
                            放弃修改并{discard?.action}
                        </Button>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            <AlertDialog
                open={!!confirm}
                onOpenChange={(open) =>
                    !open && answerTransactionConfirm('cancel')
                }
            >
                <AlertDialogContent data-testid="pending-tx-dialog">
                    <AlertDialogHeader>
                        <AlertDialogTitle>
                            {nothingLeft ? '提交没有成功' : '有未提交的修改'}
                        </AlertDialogTitle>
                        <AlertDialogDescription asChild>
                            <div className="flex flex-col gap-2 text-sm">
                                {nothingLeft ? null : (
                                    <div>
                                        {names
                                            .map((n) => `「${n}」`)
                                            .join('、')}
                                        有未提交的修改。{confirm?.action}
                                        前请选择提交还是回滚。
                                    </div>
                                )}
                                {failed.length ? (
                                    <div className="text-amber-600">
                                        {failed
                                            .map(
                                                (id) =>
                                                    `「${titleOf(tabs, id)}」`
                                            )
                                            .join('、')}
                                        的事务里有语句出错，只能回滚。
                                    </div>
                                ) : null}
                                {confirm?.error ? (
                                    <div
                                        className="whitespace-pre-wrap break-all text-destructive"
                                        data-testid="pending-tx-error"
                                    >
                                        {confirm.error}
                                    </div>
                                ) : null}
                            </div>
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <Button
                            variant="outline"
                            disabled={confirm?.busy}
                            onClick={() => answerTransactionConfirm('cancel')}
                            data-testid="pending-tx-cancel"
                        >
                            取消
                        </Button>
                        {nothingLeft ? (
                            <Button
                                onClick={() =>
                                    answerTransactionConfirm('continue')
                                }
                                data-testid="pending-tx-continue"
                            >
                                继续{confirm?.action}
                            </Button>
                        ) : (
                            <>
                                <Button
                                    variant="outline"
                                    disabled={confirm?.busy}
                                    onClick={() =>
                                        answerTransactionConfirm('rollback')
                                    }
                                    data-testid="pending-tx-rollback"
                                >
                                    回滚并{confirm?.action}
                                </Button>
                                <Button
                                    disabled={
                                        confirm?.busy || failed.length > 0
                                    }
                                    onClick={() =>
                                        answerTransactionConfirm('commit')
                                    }
                                    data-testid="pending-tx-commit"
                                >
                                    提交并{confirm?.action}
                                </Button>
                            </>
                        )}
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    );
};
