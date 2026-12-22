import React, { useEffect, useState } from 'react';
import { Copy } from 'lucide-react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/dialog/dialog';
import { Button } from '@/components/button/button';
import { Textarea } from '@/components/textarea/textarea';
import { useToast } from '@/components/toast/use-toast';
import type { QueryCell, QueryColumn } from '@/lib/desktop/desktop-bridge';
import { cellDetail } from '@/lib/desktop/query/result-format';

export interface CellDetailDialogProps {
    open: boolean;
    column?: QueryColumn;
    value: QueryCell;
    onOpenChange: (open: boolean) => void;
    /** 可编辑时传入：保存新值（null 为设为 NULL），值不合适时返回原因 */
    onSave?: (value: string | null) => string | undefined;
}

export const CellDetailDialog: React.FC<CellDetailDialogProps> = ({
    open,
    column,
    value,
    onOpenChange,
    onSave,
}) => {
    const { toast } = useToast();
    const { text, json } = cellDetail(value, column?.kind);
    const isNull = value === null || value === undefined;
    const [draft, setDraft] = useState('');
    const [error, setError] = useState<string>();
    useEffect(() => {
        if (open) {
            setDraft(isNull ? '' : text);
            setError(undefined);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const save = (next: string | null) => {
        const problem = onSave?.(next);
        if (problem) {
            setError(problem);
            return;
        }
        onOpenChange(false);
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="flex max-h-[80vh] max-w-3xl flex-col">
                <DialogHeader>
                    <DialogTitle className="truncate">
                        {column?.name ?? '单元格'}
                    </DialogTitle>
                    <DialogDescription>
                        {onSave
                            ? `编辑单元格${isNull ? '（现在是 NULL）' : ''}，保存后在提交前都可以放弃`
                            : isNull
                              ? '空值（NULL）'
                              : `${json ? 'JSON，已格式化显示' : '文本'}，共 ${text.length} 个字符`}
                    </DialogDescription>
                </DialogHeader>
                {onSave ? (
                    <Textarea
                        data-testid="cell-detail-editor"
                        className="min-h-40 flex-1 font-mono text-xs"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                    />
                ) : (
                    <pre
                        data-testid="cell-detail"
                        className="min-h-24 flex-1 overflow-auto whitespace-pre-wrap break-all rounded-md border bg-muted/40 p-3 font-mono text-xs"
                    >
                        {text}
                    </pre>
                )}
                {error ? (
                    <div className="text-xs text-destructive">{error}</div>
                ) : null}
                <div className="flex justify-end gap-2">
                    <Button
                        variant="outline"
                        className="h-8 gap-1.5 text-xs"
                        disabled={onSave ? !draft : isNull}
                        onClick={() =>
                            navigator.clipboard
                                .writeText(onSave ? draft : text)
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
                    {onSave ? (
                        <>
                            <Button
                                variant="outline"
                                className="h-8 text-xs"
                                onClick={() => save(null)}
                            >
                                设为 NULL
                            </Button>
                            <Button
                                className="h-8 text-xs"
                                onClick={() => save(draft)}
                                data-testid="cell-detail-save"
                            >
                                保存
                            </Button>
                        </>
                    ) : null}
                </div>
            </DialogContent>
        </Dialog>
    );
};
