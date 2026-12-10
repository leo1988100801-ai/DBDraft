import React from 'react';
import { Copy } from 'lucide-react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/dialog/dialog';
import { Button } from '@/components/button/button';
import { useToast } from '@/components/toast/use-toast';
import type { QueryCell, QueryColumn } from '@/lib/desktop/desktop-bridge';
import { cellDetail } from '@/lib/desktop/query/result-format';

export interface CellDetailDialogProps {
    open: boolean;
    column?: QueryColumn;
    value: QueryCell;
    onOpenChange: (open: boolean) => void;
}

export const CellDetailDialog: React.FC<CellDetailDialogProps> = ({
    open,
    column,
    value,
    onOpenChange,
}) => {
    const { toast } = useToast();
    const { text, json } = cellDetail(value, column?.kind);
    const isNull = value === null || value === undefined;
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="flex max-h-[80vh] max-w-3xl flex-col">
                <DialogHeader>
                    <DialogTitle className="truncate">
                        {column?.name ?? '单元格'}
                    </DialogTitle>
                    <DialogDescription>
                        {isNull
                            ? '空值（NULL）'
                            : `${json ? 'JSON，已格式化显示' : '文本'}，共 ${text.length} 个字符`}
                    </DialogDescription>
                </DialogHeader>
                <pre
                    data-testid="cell-detail"
                    className="min-h-24 flex-1 overflow-auto whitespace-pre-wrap break-all rounded-md border bg-muted/40 p-3 font-mono text-xs"
                >
                    {text}
                </pre>
                <div className="flex justify-end">
                    <Button
                        variant="outline"
                        className="h-8 gap-1.5 text-xs"
                        disabled={isNull}
                        onClick={() =>
                            navigator.clipboard
                                .writeText(text)
                                .then(() => toast({ title: '已复制' }))
                                .catch(() =>
                                    toast({
                                        title: '复制失败',
                                        variant: 'destructive',
                                    })
                                )
                        }
                    >
                        <Copy className="size-3.5" />
                        复制
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
};
