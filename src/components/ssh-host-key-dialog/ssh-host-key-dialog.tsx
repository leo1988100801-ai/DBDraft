import React, { useEffect, useRef, useState } from 'react';
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/alert-dialog/alert-dialog';
import {
    desktopBridge,
    type SshHostKeyRequest,
} from '@/lib/desktop/desktop-bridge';

interface Pending extends SshHostKeyRequest {
    resolve: (trust: boolean) => void;
}

/** 第一次连接跳板机时，请用户核对主机密钥指纹；确认后主进程记住它。 */
export const SshHostKeyDialog: React.FC = () => {
    const [queue, setQueue] = useState<Pending[]>([]);
    const queueRef = useRef(queue);
    queueRef.current = queue;

    useEffect(() => {
        const unregister = desktopBridge?.ssh?.onConfirmHostKey(
            (request) =>
                new Promise<boolean>((resolve) => {
                    setQueue((prev) => [...prev, { ...request, resolve }]);
                })
        );
        return () => {
            unregister?.();
            queueRef.current.forEach((p) => p.resolve(false));
        };
    }, []);

    const current = queue[0];
    // 点按钮后对话框还会触发一次关闭，只处理当前这一项一次。
    const answer = (trust: boolean) => {
        if (!current) return;
        current.resolve(trust);
        setQueue((prev) => (prev[0] === current ? prev.slice(1) : prev));
    };

    return (
        <AlertDialog
            open={!!current}
            onOpenChange={(open) => {
                if (!open) answer(false);
            }}
        >
            <AlertDialogContent data-testid="ssh-host-key-dialog">
                <AlertDialogHeader>
                    <AlertDialogTitle>确认跳板机</AlertDialogTitle>
                    <AlertDialogDescription asChild>
                        <div className="flex flex-col gap-2 text-sm">
                            <span>
                                第一次连接跳板机{' '}
                                <b>
                                    {current?.host}:{current?.port}
                                </b>
                                ，它的主机密钥指纹是：
                            </span>
                            <code
                                className="select-all break-all rounded bg-muted px-2 py-1.5 font-mono text-xs text-foreground"
                                data-testid="ssh-host-key-fingerprint"
                            >
                                {current?.fingerprint}
                            </code>
                            <span className="text-xs">
                                密钥类型：{current?.keyType || '未知'}
                                。请向服务器管理员核对指纹，确认是这台服务器后再连接。确认后会记住它，以后指纹变了会拒绝连接。
                            </span>
                        </div>
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel onClick={() => answer(false)}>
                        取消
                    </AlertDialogCancel>
                    <AlertDialogAction
                        data-testid="ssh-host-key-trust"
                        onClick={() => answer(true)}
                    >
                        信任并连接
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
};
