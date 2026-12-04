import React, { useEffect, useMemo, useState } from 'react';
import {
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/dialog/dialog';
import { Button } from '@/components/button/button';
import { Input } from '@/components/input/input';
import { Checkbox } from '@/components/checkbox/checkbox';
import { ScrollArea } from '@/components/scroll-area/scroll-area';
import { useChartDB } from '@/hooks/use-chartdb';
import { cn } from '@/lib/utils';
import {
    ER_VIEW_KIND_LABEL,
    useErViewEditRequest,
    type ErViewKind,
} from './er-view-store';

const KIND_HINT: Record<ErViewKind, string> = {
    logical: '显示表和字段的备注名，隐藏数据类型',
    physical: '显示表名、字段名和数据类型',
};

export const ErViewDialog: React.FC = () => {
    const { request, close } = useErViewEditRequest();
    const { tables } = useChartDB();
    const [name, setName] = useState('');
    const [kind, setKind] = useState<ErViewKind>('logical');
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [search, setSearch] = useState('');

    useEffect(() => {
        if (!request) return;
        setName(request.initial.name);
        setKind(request.initial.kind);
        setSelected(new Set(request.initial.tableIds));
        setSearch('');
    }, [request]);

    const sections = useMemo(() => {
        const keyword = search.trim().toLowerCase();
        const visible = tables
            .filter(
                (t) =>
                    !keyword ||
                    t.name.toLowerCase().includes(keyword) ||
                    !!t.comments?.toLowerCase().includes(keyword) ||
                    !!t.group?.toLowerCase().includes(keyword)
            )
            .sort((a, b) => a.name.localeCompare(b.name));
        const byGroup = new Map<string, typeof visible>();
        visible.forEach((t) => {
            const key = t.group ?? '';
            byGroup.set(key, [...(byGroup.get(key) ?? []), t]);
        });
        return [...byGroup.entries()]
            .sort(([a], [b]) =>
                a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)
            )
            .map(([group, items]) => ({ group, items }));
    }, [tables, search]);

    const toggle = (ids: string[], checked: boolean) =>
        setSelected((prev) => {
            const next = new Set(prev);
            ids.forEach((id) => (checked ? next.add(id) : next.delete(id)));
            return next;
        });

    const existingSelected = tables.filter((t) => selected.has(t.id)).length;
    const canSubmit = !!name.trim() && existingSelected > 0;

    const submit = () => {
        if (!canSubmit) return;
        const ids = new Set(tables.map((t) => t.id));
        close({
            name: name.trim(),
            kind,
            tableIds: [...selected].filter((id) => ids.has(id)),
        });
    };

    return (
        <Dialog
            open={!!request}
            onOpenChange={(open) => {
                if (!open) close(null);
            }}
        >
            <DialogContent
                className="flex max-h-[85vh] max-w-lg flex-col"
                showClose
                data-testid="er-view-dialog"
            >
                <DialogHeader>
                    <DialogTitle>{request?.title}</DialogTitle>
                </DialogHeader>
                <div className="flex flex-col gap-3 overflow-hidden">
                    <Input
                        autoFocus
                        placeholder="视图名称"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                    />
                    <div className="grid grid-cols-2 gap-2">
                        {(['logical', 'physical'] as const).map((k) => (
                            <button
                                key={k}
                                type="button"
                                data-kind={k}
                                className={cn(
                                    'rounded-md border px-3 py-2 text-left transition-colors hover:bg-accent',
                                    kind === k &&
                                        'border-primary bg-primary/5 ring-1 ring-primary'
                                )}
                                onClick={() => setKind(k)}
                            >
                                <div className="text-sm font-semibold">
                                    {ER_VIEW_KIND_LABEL[k]}
                                </div>
                                <div className="text-xs text-muted-foreground">
                                    {KIND_HINT[k]}
                                </div>
                            </button>
                        ))}
                    </div>
                    <Input
                        className="h-8"
                        placeholder="搜索表名、备注或分组"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                    />
                    <ScrollArea className="h-72 rounded-md border">
                        <div className="flex flex-col p-1">
                            {sections.map(({ group, items }) => {
                                const ids = items.map((t) => t.id);
                                const count = ids.filter((id) =>
                                    selected.has(id)
                                ).length;
                                return (
                                    <div key={`g-${group}`}>
                                        <label className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm font-semibold hover:bg-accent">
                                            <Checkbox
                                                checked={
                                                    count === 0
                                                        ? false
                                                        : count === ids.length
                                                          ? true
                                                          : 'indeterminate'
                                                }
                                                onCheckedChange={(checked) =>
                                                    toggle(
                                                        ids,
                                                        checked === true
                                                    )
                                                }
                                            />
                                            <span className="flex-1 truncate">
                                                {group || '未分组'}
                                            </span>
                                            <span className="text-xs font-normal text-muted-foreground">
                                                {count}/{ids.length}
                                            </span>
                                        </label>
                                        {items.map((t) => (
                                            <label
                                                key={t.id}
                                                className="flex cursor-pointer items-center gap-2 rounded py-1 pl-8 pr-2 text-sm hover:bg-accent"
                                            >
                                                <Checkbox
                                                    checked={selected.has(t.id)}
                                                    onCheckedChange={(
                                                        checked
                                                    ) =>
                                                        toggle(
                                                            [t.id],
                                                            checked === true
                                                        )
                                                    }
                                                />
                                                <span className="shrink-0">
                                                    {t.name}
                                                </span>
                                                {t.comments ? (
                                                    <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                                                        {t.comments}
                                                    </span>
                                                ) : null}
                                            </label>
                                        ))}
                                    </div>
                                );
                            })}
                            {sections.length === 0 ? (
                                <div className="p-4 text-center text-sm text-muted-foreground">
                                    没有匹配的表
                                </div>
                            ) : null}
                        </div>
                    </ScrollArea>
                </div>
                <DialogFooter className="items-center gap-2 sm:justify-between">
                    <span className="text-xs text-muted-foreground">
                        已选 {existingSelected} 张表
                    </span>
                    <div className="flex gap-2">
                        <Button
                            type="button"
                            variant="secondary"
                            onClick={() => close(null)}
                        >
                            取消
                        </Button>
                        <Button
                            type="button"
                            disabled={!canSubmit}
                            onClick={submit}
                        >
                            确定
                        </Button>
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};
