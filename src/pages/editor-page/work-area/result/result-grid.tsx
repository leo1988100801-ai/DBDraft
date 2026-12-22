import React, {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
    ArrowDown,
    ArrowUp,
    Ban,
    Copy,
    Expand,
    Loader2,
    Pencil,
    Plus,
    Search,
    Trash2,
    Undo2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Input } from '@/components/input/input';
import { Button } from '@/components/button/button';
import { useToast } from '@/components/toast/use-toast';
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
} from '@/components/context-menu/context-menu';
import type { QueryCell, QueryColumn } from '@/lib/desktop/desktop-bridge';
import {
    cellPreview,
    cellText,
    estimateWidths,
    filteredIndexes,
    sortedIndexes,
    toMarkdown,
    toTsv,
    type SortDirection,
} from '@/lib/desktop/query/result-format';
import { editText } from '@/lib/desktop/query/table-edit-store';
import { CellDetailDialog } from './cell-detail-dialog';

const ROW_HEIGHT = 24;
const NUMBER_WIDTH = 56;
const LOAD_AHEAD_ROWS = 60;

interface CellPos {
    row: number;
    col: number;
}

export interface ServerSort {
    column?: string;
    direction?: SortDirection;
    onChange: (column: string | undefined, direction: SortDirection) => void;
}

export interface ResultGridProps {
    columns: QueryColumn[];
    rows: QueryCell[][];
    done: boolean;
    limited?: boolean;
    truncated?: boolean;
    loadingMore?: boolean;
    loadError?: string;
    onLoadMore?: () => void;
    /** 表数据标签：点列头改 ORDER BY 重新查询，而不是在已取到的行里排序。 */
    serverSort?: ServerSort;
    /** 工具栏右侧的额外按钮；拿到的是显示的行（筛选、排序之后）。 */
    toolbarExtra?: (view: {
        getRows: () => QueryCell[][];
        count: number;
        filtered: boolean;
    }) => React.ReactNode;
    /** 表数据标签可编辑时传入；行号都是 rows 里的序号 */
    edit?: GridEditing;
}

export interface GridEditing {
    disabled?: boolean;
    /** 这一列不能编辑时返回原因 */
    columnReadOnly: (col: number) => string | undefined;
    rowState: (row: number) => 'new' | 'deleted' | undefined;
    cellState: (row: number, col: number) => 'edited' | 'default' | undefined;
    /** 改单元格，value 为 null 表示设为 NULL；值不合适时返回原因 */
    setCell: (
        row: number,
        col: number,
        value: string | null
    ) => string | undefined;
    addRow: () => void;
    deleteRows: (rows: number[]) => void;
    restoreRows: (rows: number[]) => void;
}

interface Editing extends CellPos {
    text: string;
}

const copyText = async (
    text: string,
    toast: ReturnType<typeof useToast>['toast'],
    what: string
) => {
    try {
        await navigator.clipboard.writeText(text);
        toast({ title: `已复制${what}` });
    } catch {
        toast({ title: '复制失败', variant: 'destructive' });
    }
};

export const ResultGrid: React.FC<ResultGridProps> = ({
    columns,
    rows,
    done,
    limited,
    truncated,
    loadingMore,
    loadError,
    onLoadMore,
    serverSort,
    toolbarExtra,
    edit,
}) => {
    const { toast } = useToast();
    const [editing, setEditing] = useState<Editing | null>(null);
    // 编辑框卸载时可能还会触发 blur，已经结束的编辑不再保存。
    const editingRef = useRef(editing);
    editingRef.current = editing;
    const [reveal, setReveal] = useState<number | null>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const [sort, setSort] = useState<{
        col: number;
        dir: SortDirection;
    } | null>(null);
    const [filter, setFilter] = useState('');
    const [widths, setWidths] = useState<number[]>(() =>
        estimateWidths(columns, rows)
    );
    const [anchor, setAnchor] = useState<CellPos | null>(null);
    const [focus, setFocus] = useState<CellPos | null>(null);
    const [detail, setDetail] = useState<CellPos | null>(null);

    // 换了一份结果（列变了）时重新估算列宽，清掉排序和选择。
    const columnKey = columns.map((c) => c.name).join('\u0001');
    const rowsReady = rows.length > 0;
    useEffect(() => {
        setWidths(estimateWidths(columns, rows));
        setSort(null);
        setAnchor(null);
        setFocus(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [columnKey, rowsReady]);

    const view = useMemo(() => {
        const indexes = filteredIndexes(rows, filter);
        return sort
            ? sortedIndexes(
                  rows,
                  indexes,
                  sort.col,
                  sort.dir,
                  columns[sort.col]?.kind
              )
            : indexes;
    }, [rows, filter, sort, columns]);

    const virtualizer = useVirtualizer({
        count: view.length,
        getScrollElement: () => scrollRef.current,
        estimateSize: () => ROW_HEIGHT,
        overscan: 20,
    });
    const items = virtualizer.getVirtualItems();
    const lastVisible = items.length ? items[items.length - 1].index : 0;

    useEffect(() => {
        if (
            !done &&
            !loadingMore &&
            !loadError &&
            onLoadMore &&
            lastVisible >= view.length - LOAD_AHEAD_ROWS
        ) {
            onLoadMore();
        }
    }, [done, loadingMore, loadError, onLoadMore, lastVisible, view.length]);

    const totalWidth = NUMBER_WIDTH + widths.reduce((sum, w) => sum + w, 0);

    const range = useMemo(() => {
        if (!anchor || !focus) return null;
        return {
            r1: Math.min(anchor.row, focus.row),
            r2: Math.max(anchor.row, focus.row),
            c1: Math.min(anchor.col, focus.col),
            c2: Math.max(anchor.col, focus.col),
        };
    }, [anchor, focus]);

    const inRange = (row: number, col: number) =>
        !!range &&
        row >= range.r1 &&
        row <= range.r2 &&
        col >= range.c1 &&
        col <= range.c2;

    /** 选中的区域；没选时是全部显示的行。 */
    const selection = useCallback(() => {
        if (!range) {
            return {
                cols: columns,
                data: view.map((i) => rows[i]),
            };
        }
        const cols = columns.slice(range.c1, range.c2 + 1);
        const data = view
            .slice(range.r1, range.r2 + 1)
            .map((i) => rows[i].slice(range.c1, range.c2 + 1));
        return { cols, data };
    }, [range, columns, rows, view]);

    const copyTsv = (header: boolean) => {
        const { cols, data } = selection();
        copyText(toTsv(cols, data, { header }), toast, ` ${data.length} 行`);
    };
    const copyMarkdown = () => {
        const { cols, data } = selection();
        copyText(
            toMarkdown(cols, data),
            toast,
            ` ${data.length} 行（Markdown）`
        );
    };
    const copyValue = () => {
        if (!focus) return;
        const value = rows[view[focus.row]]?.[focus.col];
        copyText(value === null ? 'NULL' : cellText(value), toast, '值');
    };

    const clickHeader = (col: number) => {
        if (serverSort) {
            const name = columns[col].name;
            const direction =
                serverSort.column === name && serverSort.direction === 'asc'
                    ? 'desc'
                    : 'asc';
            const clear =
                serverSort.column === name && serverSort.direction === 'desc';
            serverSort.onChange(clear ? undefined : name, direction);
            return;
        }
        setSort((current) =>
            current?.col !== col
                ? { col, dir: 'asc' }
                : current.dir === 'asc'
                  ? { col, dir: 'desc' }
                  : null
        );
    };

    const sortOf = (col: number): SortDirection | undefined =>
        serverSort
            ? serverSort.column === columns[col].name
                ? serverSort.direction
                : undefined
            : sort?.col === col
              ? sort.dir
              : undefined;

    const selectCell = (pos: CellPos, extend: boolean) => {
        setAnchor((prev) => (extend && prev ? prev : pos));
        setFocus(pos);
    };

    /** 这个位置能否编辑；不能时返回原因 */
    const editBlock = (pos: CellPos): string | undefined => {
        if (!edit) return '不能编辑';
        if (edit.disabled) return '正在提交，请稍候';
        const row = view[pos.row];
        if (row === undefined) return '不能编辑';
        if (edit.rowState(row) === 'deleted') return '这一行已标记删除';
        return edit.columnReadOnly(pos.col);
    };

    const startEdit = (pos: CellPos, initial?: string) => {
        const blocked = editBlock(pos);
        if (blocked) {
            toast({ title: `不能编辑：${blocked}` });
            return;
        }
        const row = view[pos.row];
        const text =
            edit?.cellState(row, pos.col) === 'default'
                ? ''
                : editText(rows[row]?.[pos.col]);
        if (initial === undefined && text.includes('\n')) {
            setDetail(pos);
            return;
        }
        selectCell(pos, false);
        setEditing({ ...pos, text: initial ?? text });
    };

    const commitEdit = (move?: [number, number]) => {
        if (!editing || !edit) return;
        const error = edit.setCell(
            view[editing.row],
            editing.col,
            editing.text
        );
        if (error) {
            toast({ title: error, variant: 'destructive' });
            return;
        }
        setEditing(null);
        if (move) {
            selectCell(
                {
                    row: Math.max(
                        0,
                        Math.min(view.length - 1, editing.row + move[0])
                    ),
                    col: Math.max(
                        0,
                        Math.min(columns.length - 1, editing.col + move[1])
                    ),
                },
                false
            );
        }
        scrollRef.current?.focus();
    };

    const cancelEdit = () => {
        setEditing(null);
        scrollRef.current?.focus();
    };

    const selectedRows = () =>
        range
            ? view.slice(range.r1, range.r2 + 1)
            : focus
              ? [view[focus.row]]
              : [];

    const setNull = () => {
        if (!edit || !range) return;
        for (let r = range.r1; r <= range.r2; r++) {
            for (let c = range.c1; c <= range.c2; c++) {
                if (editBlock({ row: r, col: c })) continue;
                const error = edit.setCell(view[r], c, null);
                if (error) {
                    toast({ title: error, variant: 'destructive' });
                    return;
                }
            }
        }
    };

    const addRow = () => {
        if (!edit || edit.disabled) return;
        setReveal(rows.length);
        edit.addRow();
    };

    useEffect(() => {
        if (reveal === null) return;
        const at = view.indexOf(reveal);
        if (at < 0) return;
        setReveal(null);
        setAnchor({ row: at, col: 0 });
        setFocus({ row: at, col: 0 });
        virtualizer.scrollToIndex(at, { align: 'auto' });
        scrollRef.current?.focus();
    }, [reveal, view, virtualizer]);

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (editing) return;
        const ctrl = e.ctrlKey || e.metaKey;
        if (edit && focus && !edit.disabled) {
            if (e.key === 'F2' || e.key === 'Enter') {
                e.preventDefault();
                startEdit(focus);
                return;
            }
            if (e.key.length === 1 && !ctrl && !e.altKey && !editBlock(focus)) {
                e.preventDefault();
                startEdit(focus, e.key);
                return;
            }
        }
        if (ctrl && e.key.toLowerCase() === 'c') {
            e.preventDefault();
            copyTsv(false);
            return;
        }
        if (ctrl && e.key.toLowerCase() === 'a') {
            e.preventDefault();
            if (!view.length) return;
            setAnchor({ row: 0, col: 0 });
            setFocus({ row: view.length - 1, col: columns.length - 1 });
            return;
        }
        if (e.key === 'Enter' && focus) {
            e.preventDefault();
            setDetail(focus);
            return;
        }
        const moves: Record<string, [number, number]> = {
            ArrowUp: [-1, 0],
            ArrowDown: [1, 0],
            ArrowLeft: [0, -1],
            ArrowRight: [0, 1],
        };
        const move = moves[e.key];
        if (!move || !focus) return;
        e.preventDefault();
        const next = {
            row: Math.max(0, Math.min(view.length - 1, focus.row + move[0])),
            col: Math.max(0, Math.min(columns.length - 1, focus.col + move[1])),
        };
        selectCell(next, e.shiftKey);
        virtualizer.scrollToIndex(next.row, { align: 'auto' });
    };

    const startResize = (col: number, e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const start = widths[col];
        const onMove = (ev: MouseEvent) => {
            const width = Math.max(40, start + ev.clientX - startX);
            setWidths((prev) => prev.map((w, i) => (i === col ? width : w)));
        };
        const onUp = () => {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
    };

    const status = limited
        ? `已达到上限，只取了前 ${rows.length} 行`
        : truncated
          ? `脚本中间的语句只保留第一批 ${rows.length} 行`
          : done
            ? `共 ${rows.length} 行`
            : `已取 ${rows.length} 行，滚动到底部继续读取`;
    const statusText = `${filter.trim() ? `显示 ${view.length} 行，` : ''}${status}${serverSort || !sort ? '' : '（排序只对已取到的行）'}`;

    const detailValue = detail ? rows[view[detail.row]]?.[detail.col] : null;

    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="flex h-8 shrink-0 items-center gap-2 border-b px-2 text-xs">
                <div className="relative w-56">
                    <Search className="absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        value={filter}
                        onChange={(e) => setFilter(e.target.value)}
                        placeholder="在已取到的行里筛选"
                        className="h-6 pl-7 text-xs"
                    />
                </div>
                <span
                    className="min-w-0 truncate whitespace-nowrap text-muted-foreground"
                    data-testid="grid-status"
                    title={statusText}
                >
                    {statusText}
                </span>
                {loadingMore ? (
                    <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
                ) : null}
                {loadError ? (
                    <span className="text-red-600">
                        读取失败：{loadError}{' '}
                        <button
                            type="button"
                            className="underline"
                            onClick={onLoadMore}
                        >
                            重试
                        </button>
                    </span>
                ) : null}
                <div className="ml-auto flex items-center gap-1">
                    {edit ? (
                        <>
                            <Button
                                variant="ghost"
                                className="h-6 gap-1 px-2 text-xs"
                                disabled={edit.disabled}
                                onClick={addRow}
                                data-testid="edit-add-row"
                            >
                                <Plus className="size-3.5" />
                                新增行
                            </Button>
                            <Button
                                variant="ghost"
                                className="h-6 gap-1 px-2 text-xs"
                                disabled={edit.disabled || !focus}
                                title="删除选中的行，提交后生效"
                                onClick={() => edit.deleteRows(selectedRows())}
                                data-testid="edit-delete-rows"
                            >
                                <Trash2 className="size-3.5" />
                                删除选中行
                            </Button>
                            <div className="mx-0.5 h-4 w-px bg-border" />
                        </>
                    ) : null}
                    <Button
                        variant="ghost"
                        className="h-6 gap-1 px-2 text-xs"
                        title="复制选中的单元格（没选时复制全部显示的行），带列名，可粘贴到表格软件"
                        onClick={() => copyTsv(true)}
                    >
                        <Copy className="size-3.5" />
                        复制 TSV
                    </Button>
                    <Button
                        variant="ghost"
                        className="h-6 gap-1 px-2 text-xs"
                        title="复制为 Markdown 表格"
                        onClick={copyMarkdown}
                    >
                        <Copy className="size-3.5" />
                        复制 Markdown
                    </Button>
                    {toolbarExtra?.({
                        getRows: () => view.map((i) => rows[i]),
                        count: view.length,
                        filtered: !!filter.trim(),
                    })}
                </div>
            </div>
            <ContextMenu>
                <ContextMenuTrigger asChild>
                    <div
                        ref={scrollRef}
                        tabIndex={0}
                        role="grid"
                        aria-rowcount={view.length}
                        aria-colcount={columns.length}
                        className="relative min-h-0 flex-1 overflow-auto font-mono text-xs outline-none"
                        onKeyDown={onKeyDown}
                    >
                        <div style={{ width: totalWidth, minWidth: '100%' }}>
                            <div
                                role="row"
                                className="sticky top-0 z-20 flex border-b bg-muted"
                                style={{ height: ROW_HEIGHT }}
                            >
                                <div
                                    className="sticky left-0 z-30 shrink-0 border-r bg-muted"
                                    style={{ width: NUMBER_WIDTH }}
                                />
                                {columns.map((column, c) => {
                                    const dir = sortOf(c);
                                    return (
                                        <div
                                            key={`${c}:${column.name}`}
                                            role="columnheader"
                                            title={`${column.name}${column.kind ? `（${column.kind}）` : ''}\n点击排序`}
                                            className="relative flex shrink-0 cursor-pointer select-none items-center gap-1 border-r px-2 font-sans font-medium hover:bg-accent"
                                            style={{ width: widths[c] }}
                                            onClick={() => clickHeader(c)}
                                        >
                                            <span className="truncate">
                                                {column.name}
                                            </span>
                                            {dir === 'asc' ? (
                                                <ArrowUp className="size-3 shrink-0" />
                                            ) : dir === 'desc' ? (
                                                <ArrowDown className="size-3 shrink-0" />
                                            ) : null}
                                            <span
                                                className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize"
                                                onMouseDown={(e) =>
                                                    startResize(c, e)
                                                }
                                                onClick={(e) =>
                                                    e.stopPropagation()
                                                }
                                            />
                                        </div>
                                    );
                                })}
                            </div>
                            <div
                                className="relative"
                                style={{ height: virtualizer.getTotalSize() }}
                            >
                                {items.map((item) => {
                                    const dataRow = view[item.index];
                                    const row = rows[dataRow];
                                    const rowState = edit?.rowState(dataRow);
                                    return (
                                        <div
                                            key={item.key}
                                            role="row"
                                            aria-rowindex={item.index + 1}
                                            data-row-state={rowState}
                                            className={cn(
                                                'absolute left-0 flex w-full border-b border-border/60 hover:bg-accent/40',
                                                rowState === 'new' &&
                                                    'bg-emerald-50 dark:bg-emerald-950/40',
                                                rowState === 'deleted' &&
                                                    'bg-red-50 text-muted-foreground line-through dark:bg-red-950/40'
                                            )}
                                            style={{
                                                height: ROW_HEIGHT,
                                                transform: `translateY(${item.start}px)`,
                                            }}
                                        >
                                            <div
                                                className="sticky left-0 z-10 shrink-0 border-r bg-muted/80 px-1 text-right text-muted-foreground"
                                                style={{
                                                    width: NUMBER_WIDTH,
                                                    lineHeight: `${ROW_HEIGHT}px`,
                                                }}
                                            >
                                                {rowState === 'new'
                                                    ? '+'
                                                    : dataRow + 1}
                                            </div>
                                            {columns.map((column, c) => {
                                                const value = row[c];
                                                const cellState =
                                                    edit?.cellState(dataRow, c);
                                                const isNull =
                                                    value === null ||
                                                    value === undefined;
                                                if (
                                                    editing &&
                                                    editing.row ===
                                                        item.index &&
                                                    editing.col === c
                                                ) {
                                                    return (
                                                        <input
                                                            key={c}
                                                            autoFocus
                                                            className="shrink-0 border border-primary bg-background px-2 outline-none"
                                                            style={{
                                                                width: widths[
                                                                    c
                                                                ],
                                                                height: ROW_HEIGHT,
                                                            }}
                                                            value={editing.text}
                                                            data-testid="cell-editor"
                                                            onChange={(e) =>
                                                                setEditing({
                                                                    ...editing,
                                                                    text: e
                                                                        .target
                                                                        .value,
                                                                })
                                                            }
                                                            onKeyDown={(e) => {
                                                                e.stopPropagation();
                                                                if (
                                                                    e.key ===
                                                                    'Enter'
                                                                ) {
                                                                    e.preventDefault();
                                                                    commitEdit([
                                                                        1, 0,
                                                                    ]);
                                                                } else if (
                                                                    e.key ===
                                                                    'Tab'
                                                                ) {
                                                                    e.preventDefault();
                                                                    commitEdit([
                                                                        0,
                                                                        e.shiftKey
                                                                            ? -1
                                                                            : 1,
                                                                    ]);
                                                                } else if (
                                                                    e.key ===
                                                                    'Escape'
                                                                ) {
                                                                    e.preventDefault();
                                                                    cancelEdit();
                                                                }
                                                            }}
                                                            onBlur={() => {
                                                                if (
                                                                    editingRef.current
                                                                ) {
                                                                    commitEdit();
                                                                }
                                                            }}
                                                        />
                                                    );
                                                }
                                                return (
                                                    <div
                                                        key={c}
                                                        role="gridcell"
                                                        data-edit-state={
                                                            cellState
                                                        }
                                                        className={cn(
                                                            'shrink-0 truncate border-r border-border/60 px-2',
                                                            column.kind ===
                                                                'number' &&
                                                                'text-right',
                                                            (isNull ||
                                                                cellState ===
                                                                    'default') &&
                                                                'italic text-muted-foreground/70',
                                                            cellState ===
                                                                'edited' &&
                                                                'bg-amber-100 dark:bg-amber-900/40',
                                                            inRange(
                                                                item.index,
                                                                c
                                                            ) &&
                                                                'bg-primary/15',
                                                            focus?.row ===
                                                                item.index &&
                                                                focus.col ===
                                                                    c &&
                                                                'outline outline-1 -outline-offset-1 outline-primary'
                                                        )}
                                                        style={{
                                                            width: widths[c],
                                                            lineHeight: `${ROW_HEIGHT}px`,
                                                        }}
                                                        onMouseDown={(e) => {
                                                            if (
                                                                e.button === 2
                                                            ) {
                                                                if (
                                                                    !inRange(
                                                                        item.index,
                                                                        c
                                                                    )
                                                                ) {
                                                                    selectCell(
                                                                        {
                                                                            row: item.index,
                                                                            col: c,
                                                                        },
                                                                        false
                                                                    );
                                                                }
                                                                return;
                                                            }
                                                            selectCell(
                                                                {
                                                                    row: item.index,
                                                                    col: c,
                                                                },
                                                                e.shiftKey
                                                            );
                                                        }}
                                                        onDoubleClick={() => {
                                                            const pos = {
                                                                row: item.index,
                                                                col: c,
                                                            };
                                                            if (
                                                                edit &&
                                                                !editBlock(pos)
                                                            ) {
                                                                startEdit(pos);
                                                            } else {
                                                                setDetail(pos);
                                                            }
                                                        }}
                                                    >
                                                        {cellState === 'default'
                                                            ? '默认'
                                                            : isNull
                                                              ? 'NULL'
                                                              : cellPreview(
                                                                    value
                                                                )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                        {view.length === 0 ? (
                            <div className="p-3 font-sans text-muted-foreground">
                                {rows.length ? '没有匹配的行' : '没有数据'}
                            </div>
                        ) : null}
                    </div>
                </ContextMenuTrigger>
                <ContextMenuContent className="w-52">
                    <ContextMenuItem disabled={!focus} onClick={copyValue}>
                        <Copy className="mr-2 size-4" />
                        复制值
                    </ContextMenuItem>
                    <ContextMenuItem onClick={() => copyTsv(false)}>
                        复制为 TSV
                    </ContextMenuItem>
                    <ContextMenuItem onClick={() => copyTsv(true)}>
                        复制为 TSV（带列名）
                    </ContextMenuItem>
                    <ContextMenuItem onClick={copyMarkdown}>
                        复制为 Markdown
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem
                        disabled={!focus}
                        onClick={() => focus && setDetail(focus)}
                    >
                        <Expand className="mr-2 size-4" />
                        查看完整内容
                    </ContextMenuItem>
                    {edit ? (
                        <>
                            <ContextMenuSeparator />
                            <ContextMenuItem
                                disabled={!focus || !!editBlock(focus)}
                                onClick={() => focus && startEdit(focus)}
                            >
                                <Pencil className="mr-2 size-4" />
                                编辑单元格（F2）
                            </ContextMenuItem>
                            <ContextMenuItem
                                disabled={!focus || edit.disabled}
                                onClick={setNull}
                                data-testid="edit-set-null"
                            >
                                <Ban className="mr-2 size-4" />
                                设为 NULL
                            </ContextMenuItem>
                            <ContextMenuItem
                                disabled={edit.disabled}
                                onClick={addRow}
                            >
                                <Plus className="mr-2 size-4" />
                                新增行
                            </ContextMenuItem>
                            <ContextMenuItem
                                disabled={!focus || edit.disabled}
                                onClick={() => edit.deleteRows(selectedRows())}
                            >
                                <Trash2 className="mr-2 size-4" />
                                删除选中的行
                            </ContextMenuItem>
                            <ContextMenuItem
                                disabled={
                                    edit.disabled ||
                                    !selectedRows().some(
                                        (r) => edit.rowState(r) === 'deleted'
                                    )
                                }
                                onClick={() => edit.restoreRows(selectedRows())}
                                data-testid="edit-restore-rows"
                            >
                                <Undo2 className="mr-2 size-4" />
                                恢复删除的行
                            </ContextMenuItem>
                        </>
                    ) : null}
                </ContextMenuContent>
            </ContextMenu>
            <CellDetailDialog
                open={!!detail}
                column={detail ? columns[detail.col] : undefined}
                value={
                    detail &&
                    edit?.cellState(view[detail.row], detail.col) === 'default'
                        ? null
                        : (detailValue ?? null)
                }
                onOpenChange={(open) => !open && setDetail(null)}
                onSave={
                    detail && edit && !editBlock(detail)
                        ? (value) =>
                              edit.setCell(view[detail.row], detail.col, value)
                        : undefined
                }
            />
        </div>
    );
};
