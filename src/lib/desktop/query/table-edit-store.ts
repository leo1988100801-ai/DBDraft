import { useSyncExternalStore } from 'react';
import type {
    QueryCell,
    QueryColumn,
    TableEditChanges,
    TableEditValue,
} from '@/lib/desktop/desktop-bridge';

// 表数据标签里还没提交的修改：按结果里的行号记改过的单元格、删除的行，另记新增的行。
// 新增的行排在查询结果后面，网格里的行号 = 结果行数 + 新增行的序号。

export interface TableEdits {
    /** 结果里第几行 → 列名 → 新值 */
    updates: ReadonlyMap<number, ReadonlyMap<string, TableEditValue>>;
    deletes: ReadonlySet<number>;
    /** 新增的行：列名 → 值，没填的列用数据库默认值 */
    inserts: ReadonlyMap<string, TableEditValue>[];
}

const EMPTY: TableEdits = {
    updates: new Map(),
    deletes: new Set(),
    inserts: [],
};

const edits = new Map<string, TableEdits>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

const set = (tabId: string, next: TableEdits) => {
    if (!next.updates.size && !next.deletes.size && !next.inserts.length) {
        edits.delete(tabId);
    } else {
        edits.set(tabId, next);
    }
    emit();
};

export const getTableEdits = (tabId: string) => edits.get(tabId) ?? EMPTY;

export const useTableEdits = (tabId: string) =>
    useSyncExternalStore(subscribe, () => getTableEdits(tabId));

export const editCounts = (e: TableEdits) => ({
    updates: [...e.updates.keys()].filter((row) => !e.deletes.has(row)).length,
    deletes: e.deletes.size,
    inserts: e.inserts.length,
});

export const hasTableEdits = (tabId: string) => edits.has(tabId);

export const editedTabIds = (tabIds: string[]) =>
    tabIds.filter((id) => edits.has(id));

/** 编辑框里显示的文本 */
export const editText = (value: QueryCell | undefined): string => {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
};

const sameAsOriginal = (original: QueryCell, value: TableEditValue) =>
    original === null || original === undefined
        ? value === null
        : value !== null && editText(original) === value;

const NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;
const BOOL: Record<string, string> = {
    true: 'true',
    t: 'true',
    '1': 'true',
    yes: 'true',
    false: 'false',
    f: 'false',
    '0': 'false',
    no: 'false',
};

/** 检查并规范输入的文本；不合适时返回 error。 */
export const parseEditText = (
    kind: QueryColumn['kind'],
    text: string
): { value: string } | { error: string } => {
    if (kind === 'number') {
        const t = text.trim();
        if (!t) return { error: '数字列不能填空文本，要清空请设为 NULL' };
        if (!NUMBER.test(t) && !/^[-+]?(NaN|Infinity)$/i.test(t)) {
            return { error: '这一列需要数字' };
        }
        return { value: t };
    }
    if (kind === 'bool') {
        const v = BOOL[text.trim().toLowerCase()];
        return v ? { value: v } : { error: '这一列只能填 true 或 false' };
    }
    if (kind === 'json') {
        try {
            JSON.parse(text);
        } catch {
            return { error: 'JSON 格式不正确' };
        }
    }
    return { value: text };
};

/** 改一个单元格；改回原值时去掉这项修改。 */
export const setCellEdit = (
    tabId: string,
    baseRows: QueryCell[][],
    columns: QueryColumn[],
    row: number,
    col: number,
    value: TableEditValue
) => {
    const current = getTableEdits(tabId);
    const name = columns[col]?.name;
    if (name === undefined) return;
    if (row >= baseRows.length) {
        const i = row - baseRows.length;
        const target = current.inserts[i];
        if (!target) return;
        const inserts = current.inserts.slice();
        inserts[i] = new Map(target).set(name, value);
        set(tabId, { ...current, inserts });
        return;
    }
    const rowEdits = new Map(current.updates.get(row));
    if (sameAsOriginal(baseRows[row]?.[col], value)) rowEdits.delete(name);
    else rowEdits.set(name, value);
    const updates = new Map(current.updates);
    if (rowEdits.size) updates.set(row, rowEdits);
    else updates.delete(row);
    set(tabId, { ...current, updates });
};

export const addInsertRow = (tabId: string) => {
    const current = getTableEdits(tabId);
    set(tabId, { ...current, inserts: [...current.inserts, new Map()] });
};

/** 删除行：结果里的行标记为删除，新增的行直接去掉。 */
export const deleteEditRows = (
    tabId: string,
    baseCount: number,
    rows: number[]
) => {
    const current = getTableEdits(tabId);
    const deletes = new Set(current.deletes);
    const dropped = new Set<number>();
    for (const row of rows) {
        if (row < baseCount) deletes.add(row);
        else dropped.add(row - baseCount);
    }
    set(tabId, {
        ...current,
        deletes,
        inserts: current.inserts.filter((_, i) => !dropped.has(i)),
    });
};

export const restoreEditRows = (tabId: string, rows: number[]) => {
    const current = getTableEdits(tabId);
    const deletes = new Set(current.deletes);
    rows.forEach((row) => deletes.delete(row));
    set(tabId, { ...current, deletes });
};

export const discardTableEdits = (tabId: string) => {
    if (!edits.has(tabId)) return;
    edits.delete(tabId);
    emit();
};

/** 网格显示的行：结果加上修改，后面接新增的行（没填的列显示为空，另用 isDefaultCell 区分）。 */
export const displayRows = (
    e: TableEdits,
    columns: QueryColumn[],
    baseRows: QueryCell[][]
): QueryCell[][] => {
    if (!e.updates.size && !e.inserts.length) return baseRows;
    const rows = baseRows.map((row, i) => {
        const changed = e.updates.get(i);
        return changed
            ? columns.map((c, col) =>
                  changed.has(c.name) ? (changed.get(c.name) ?? null) : row[col]
              )
            : row;
    });
    for (const values of e.inserts) {
        rows.push(
            columns.map((c) =>
                values.has(c.name) ? (values.get(c.name) ?? null) : null
            )
        );
    }
    return rows;
};

export const rowEditState = (
    e: TableEdits,
    baseCount: number,
    row: number
): 'new' | 'deleted' | undefined =>
    row >= baseCount ? 'new' : e.deletes.has(row) ? 'deleted' : undefined;

export const isEditedCell = (
    e: TableEdits,
    baseCount: number,
    row: number,
    name: string
) =>
    row >= baseCount
        ? !!e.inserts[row - baseCount]?.has(name)
        : !!e.updates.get(row)?.has(name);

export const isDefaultCell = (
    e: TableEdits,
    baseCount: number,
    row: number,
    name: string
) => row >= baseCount && !e.inserts[row - baseCount]?.has(name);

/** 转成提交给主进程的修改：键和原值取查询结果里的值。 */
export const buildTableChanges = (
    e: TableEdits,
    columns: QueryColumn[],
    baseRows: QueryCell[][],
    key: string[]
): TableEditChanges => {
    const index = new Map(columns.map((c, i) => [c.name, i]));
    const pick = (row: QueryCell[], names: string[]) =>
        Object.fromEntries(
            names.map((name) => [name, row[index.get(name) ?? -1] ?? null])
        );
    const deletes = [...e.deletes]
        .sort((a, b) => a - b)
        .map((row) => ({ key: pick(baseRows[row], key) }));
    const updates = [...e.updates.entries()]
        .filter(([row]) => !e.deletes.has(row))
        .sort(([a], [b]) => a - b)
        .map(([row, changed]) => ({
            key: pick(baseRows[row], key),
            old: pick(baseRows[row], [...changed.keys()]),
            set: Object.fromEntries(changed),
        }));
    const inserts = e.inserts.map((values) => ({
        values: Object.fromEntries(values),
    }));
    return { updates, deletes, inserts };
};

// 关闭标签、重新查询、离开项目前，有没提交的修改时询问是否放弃。
export interface DiscardConfirm {
    tabIds: string[];
    /** 要做的操作，如“关闭标签” */
    action: string;
}

let confirm: DiscardConfirm | null = null;
let resolveConfirm: ((proceed: boolean) => void) | null = null;

/** 有没提交的修改时询问；放弃修改后返回 true，取消返回 false。没有修改时直接返回 true。 */
export const confirmDiscardEdits = (
    tabIds: string[],
    action: string
): Promise<boolean> => {
    const ids = editedTabIds(tabIds);
    if (!ids.length) return Promise.resolve(true);
    resolveConfirm?.(false);
    return new Promise((resolve) => {
        resolveConfirm = resolve;
        confirm = { tabIds: ids, action };
        emit();
    });
};

export const answerDiscardConfirm = (discard: boolean) => {
    const current = confirm;
    if (!current) return;
    if (discard) current.tabIds.forEach((id) => edits.delete(id));
    const resolve = resolveConfirm;
    resolveConfirm = null;
    confirm = null;
    emit();
    resolve?.(discard);
};

export const useDiscardConfirm = () =>
    useSyncExternalStore(subscribe, () => confirm);
