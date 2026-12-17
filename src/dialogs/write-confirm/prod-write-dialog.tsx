import React, { useEffect, useState } from 'react';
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
import { Input } from '@/components/input/input';

export interface ProdWriteDialogProps {
    open: boolean;
    /** 要输入的连接名 */
    name: string;
    sql: string;
    onConfirm: () => void;
    onCancel: () => void;
}

/** 生产连接执行写语句前，要求输入连接名。 */
export const ProdWriteDialog: React.FC<ProdWriteDialogProps> = ({
    open,
    name,
    sql,
    onConfirm,
    onCancel,
}) => {
    const [value, setValue] = useState('');
    useEffect(() => {
        if (open) setValue('');
    }, [open]);
    const ready = value.trim() === name.trim();
    return (
        <AlertDialog open={open} onOpenChange={(o) => !o && onCancel()}>
            <AlertDialogContent data-testid="prod-write-dialog">
                <AlertDialogHeader>
                    <AlertDialogTitle>
                        在生产连接上执行写语句？
                    </AlertDialogTitle>
                    <AlertDialogDescription asChild>
                        <div className="flex flex-col gap-2 text-sm">
                            <div>
                                「{name}
                                」是生产连接，下面的语句会修改数据库。请输入连接名确认：
                            </div>
                            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-muted px-2 py-1.5 font-mono text-xs text-foreground">
                                {sql.length > 2000
                                    ? `${sql.slice(0, 2000)}…`
                                    : sql}
                            </pre>
                            <Input
                                className="h-8"
                                value={value}
                                placeholder={name}
                                onChange={(e) => setValue(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter' && ready) onConfirm();
                                }}
                                data-testid="prod-write-name"
                            />
                        </div>
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel>取消</AlertDialogCancel>
                    <AlertDialogAction
                        className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                        disabled={!ready}
                        onClick={onConfirm}
                        data-testid="prod-write-confirm"
                    >
                        确认执行
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
};
