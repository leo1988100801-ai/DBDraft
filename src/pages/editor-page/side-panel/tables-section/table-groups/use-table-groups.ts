import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import type { DBTable } from '@/lib/domain/db-table';
import { useChartDB } from '@/hooks/use-chartdb';

// Empty groups and collapsed state are UI-only, kept per diagram in localStorage.
// Group membership itself is stored on the table (`table.group`).
interface GroupUiState {
    extraGroups: string[];
    collapsed: string[];
    /** Group name -> remark */
    comments: Record<string, string>;
}

interface PromptOptions {
    placeholder?: string;
    allowEmpty?: boolean;
    multiline?: boolean;
}

interface PromptState extends PromptOptions {
    title: string;
    initial: string;
    resolve: (value: string | null) => void;
}

const storageKey = (diagramId: string) => `chartdb-table-groups-${diagramId}`;
const listeners = new Set<() => void>();
const uiCache = new Map<string, GroupUiState>();
let prompt: PromptState | null = null;
/** Group whose tables alone are shown on the canvas; not saved. */
let groupView: string | null = null;

const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

const emptyState: GroupUiState = {
    extraGroups: [],
    collapsed: [],
    comments: {},
};

const sanitizeComments = (value: unknown): Record<string, string> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).filter(
            (entry): entry is [string, string] =>
                typeof entry[1] === 'string' && entry[1].trim() !== ''
        )
    );
};

const sanitizeUi = (
    state: Partial<GroupUiState> | undefined
): GroupUiState => ({
    extraGroups: Array.isArray(state?.extraGroups) ? state.extraGroups : [],
    collapsed: Array.isArray(state?.collapsed) ? state.collapsed : [],
    comments: sanitizeComments(state?.comments),
});

const readUi = (diagramId: string): GroupUiState => {
    const cached = uiCache.get(diagramId);
    if (cached) return cached;
    let state = emptyState;
    try {
        const raw = localStorage.getItem(storageKey(diagramId));
        if (raw) state = sanitizeUi(JSON.parse(raw));
    } catch {
        state = emptyState;
    }
    uiCache.set(diagramId, state);
    return state;
};

const writeUi = (diagramId: string, state: GroupUiState) => {
    uiCache.set(diagramId, state);
    localStorage.setItem(storageKey(diagramId), JSON.stringify(state));
    emit();
};

export const subscribeGroupUi = subscribe;

export const getGroupUiState = (diagramId: string): GroupUiState =>
    readUi(diagramId);

export const setGroupUiState = (
    diagramId: string,
    state: Partial<GroupUiState> | undefined
) => writeUi(diagramId, sanitizeUi(state));

export const requestGroupName = (
    title: string,
    initial = '',
    options: PromptOptions = {}
) =>
    new Promise<string | null>((resolve) => {
        prompt?.resolve(null);
        prompt = { ...options, title, initial, resolve };
        emit();
    });

export const useGroupView = () =>
    useSyncExternalStore(subscribe, () => groupView);

export const setGroupView = (group: string | null) => {
    groupView = group;
    emit();
};

export const usePromptState = () => {
    const state = useSyncExternalStore(subscribe, () => prompt);
    const close = useCallback((value: string | null) => {
        const current = prompt;
        prompt = null;
        emit();
        current?.resolve(value);
    }, []);
    return { prompt: state, close };
};

const genericPrefixes = new Set(['t', 'tb', 'tbl', 'tab', 'table']);

/** `ord_order` -> `ord`, `t_ord_item` -> `ord`; null when there is no prefix. */
export const tablePrefix = (name: string): string | null => {
    const parts = name.split('_').filter(Boolean);
    while (parts.length > 2 && genericPrefixes.has(parts[0].toLowerCase())) {
        parts.shift();
    }
    if (parts.length < 2 || genericPrefixes.has(parts[0].toLowerCase())) {
        return null;
    }
    return parts[0].toLowerCase();
};

export const UNGROUPED = '__ungrouped__';

export const groupDroppableId = (group: string | null) =>
    `group:${group ?? UNGROUPED}`;

export const useGroupText = () => {
    const { i18n } = useTranslation();
    const zh = i18n.resolvedLanguage?.startsWith('zh') ?? true;
    return zh
        ? {
              groups: '分组',
              newGroup: '新建分组...',
              newGroupTitle: '新建分组',
              renameGroup: '重命名分组...',
              renameGroupTitle: '重命名分组',
              dissolveGroup: '解散分组',
              autoGroup: '按表名前缀自动分组',
              dissolveAll: '解散所有分组',
              ungrouped: '未分组',
              moveTo: '移动到分组',
              removeFromGroup: '移出分组',
              groupName: '分组名称',
              ok: '确定',
              cancel: '取消',
              autoGroupTitle: '按表名前缀自动分组',
              autoGroupDescription: (tables: number, groups: string[]) =>
                  tables
                      ? `将把 ${tables} 张未分组的表分到 ${groups.length} 个分组：${groups.join('、')}。已经分组的表不变。`
                      : '没有找到可以按前缀分组的表（同一前缀至少 2 张表，已分组的表不参与）。',
              apply: '分组',
              editComment: '编辑备注...',
              commentTitle: (group: string) => `分组「${group}」的备注`,
              commentPlaceholder: '分组备注，可留空',
              viewGroupEr: '查看分组 ER 图',
              viewingGroup: (group: string) =>
                  `正在查看分组「${group}」的 ER 图`,
              showAll: '显示全部',
              newTable: '新增表',
              newGroupInline: '新建分组…',
          }
        : {
              groups: 'Groups',
              newGroup: 'New group...',
              newGroupTitle: 'New group',
              renameGroup: 'Rename group...',
              renameGroupTitle: 'Rename group',
              dissolveGroup: 'Dissolve group',
              autoGroup: 'Group by table name prefix',
              dissolveAll: 'Dissolve all groups',
              ungrouped: 'Ungrouped',
              moveTo: 'Move to group',
              removeFromGroup: 'Remove from group',
              groupName: 'Group name',
              ok: 'OK',
              cancel: 'Cancel',
              autoGroupTitle: 'Group by table name prefix',
              autoGroupDescription: (tables: number, groups: string[]) =>
                  tables
                      ? `${tables} ungrouped tables will be put into ${groups.length} groups: ${groups.join(', ')}. Grouped tables are not changed.`
                      : 'No tables to group (a prefix needs at least 2 tables; grouped tables are skipped).',
              apply: 'Group',
              editComment: 'Edit remark...',
              commentTitle: (group: string) => `Remark of group "${group}"`,
              commentPlaceholder: 'Group remark (optional)',
              viewGroupEr: 'Show group ER diagram',
              viewingGroup: (group: string) =>
                  `Showing ER diagram of group "${group}"`,
              showAll: 'Show all',
              newTable: 'New table',
              newGroupInline: 'New group…',
          };
};

export const useTableGroups = () => {
    const { currentDiagram, tables, updateTablesState, readonly } =
        useChartDB();
    const diagramId = currentDiagram.id;
    const ui = useSyncExternalStore(subscribe, () => readUi(diagramId));

    const groups = useMemo(() => {
        const names = new Set<string>(ui.extraGroups);
        tables.forEach((table) => {
            if (table.group) names.add(table.group);
        });
        return [...names].sort((a, b) => a.localeCompare(b));
    }, [tables, ui.extraGroups]);

    const updateUi = useCallback(
        (fn: (state: GroupUiState) => GroupUiState) =>
            writeUi(diagramId, fn(readUi(diagramId))),
        [diagramId]
    );

    const setTableGroups = useCallback(
        (assign: (table: DBTable) => string | null | undefined) =>
            updateTablesState((current) =>
                current.map((table) => {
                    const group = assign(table);
                    return group === undefined
                        ? { id: table.id }
                        : { id: table.id, group };
                })
            ),
        [updateTablesState]
    );

    const addGroup = useCallback(
        (name: string) =>
            updateUi((state) => ({
                ...state,
                extraGroups: [...new Set([...state.extraGroups, name])],
            })),
        [updateUi]
    );

    const moveTablesToGroup = useCallback(
        (tableIds: string[], group: string | null) => {
            const ids = new Set(tableIds);
            return setTableGroups((table) =>
                ids.has(table.id) ? group : undefined
            );
        },
        [setTableGroups]
    );

    const renameGroup = useCallback(
        async (from: string, to: string) => {
            if (!to || from === to) return;
            updateUi((state) => {
                const comments = { ...state.comments };
                if (comments[from] !== undefined) {
                    comments[to] = comments[from];
                    delete comments[from];
                }
                return {
                    extraGroups: state.extraGroups.map((g) =>
                        g === from ? to : g
                    ),
                    collapsed: state.collapsed.map((g) =>
                        g === from ? to : g
                    ),
                    comments,
                };
            });
            if (groupView === from) setGroupView(to);
            await setTableGroups((table) =>
                table.group === from ? to : undefined
            );
        },
        [updateUi, setTableGroups]
    );

    const dissolveGroup = useCallback(
        async (name: string) => {
            updateUi((state) => {
                const comments = { ...state.comments };
                delete comments[name];
                return {
                    extraGroups: state.extraGroups.filter((g) => g !== name),
                    collapsed: state.collapsed.filter((g) => g !== name),
                    comments,
                };
            });
            await setTableGroups((table) =>
                table.group === name ? null : undefined
            );
        },
        [updateUi, setTableGroups]
    );

    const dissolveAll = useCallback(async () => {
        updateUi(() => emptyState);
        await setTableGroups((table) => (table.group ? null : undefined));
    }, [updateUi, setTableGroups]);

    const previewAutoGroup = useCallback(() => {
        const byPrefix = new Map<string, string[]>();
        tables
            .filter((table) => !table.group)
            .forEach((table) => {
                const prefix = tablePrefix(table.name);
                if (!prefix) return;
                byPrefix.set(prefix, [
                    ...(byPrefix.get(prefix) ?? []),
                    table.id,
                ]);
            });
        const assignment = new Map<string, string>();
        [...byPrefix.entries()]
            .filter(([, ids]) => ids.length >= 2)
            .forEach(([prefix, ids]) =>
                ids.forEach((id) => assignment.set(id, prefix))
            );
        return {
            assignment,
            groups: [...new Set(assignment.values())].sort(),
        };
    }, [tables]);

    const applyAutoGroup = useCallback(
        (assignment: Map<string, string>) =>
            setTableGroups((table) => assignment.get(table.id)),
        [setTableGroups]
    );

    const groupComment = useCallback(
        (name: string) => ui.comments[name] ?? '',
        [ui.comments]
    );

    const setGroupComment = useCallback(
        (name: string, comment: string) =>
            updateUi((state) => {
                const comments = { ...state.comments };
                if (comment.trim()) comments[name] = comment.trim();
                else delete comments[name];
                return { ...state, comments };
            }),
        [updateUi]
    );

    const isCollapsed = useCallback(
        (name: string) => ui.collapsed.includes(name),
        [ui.collapsed]
    );

    const toggleCollapsed = useCallback(
        (name: string) =>
            updateUi((state) => ({
                ...state,
                collapsed: state.collapsed.includes(name)
                    ? state.collapsed.filter((g) => g !== name)
                    : [...state.collapsed, name],
            })),
        [updateUi]
    );

    return {
        groups,
        readonly: !!readonly,
        addGroup,
        moveTablesToGroup,
        renameGroup,
        dissolveGroup,
        dissolveAll,
        previewAutoGroup,
        applyAutoGroup,
        groupComment,
        setGroupComment,
        isCollapsed,
        toggleCollapsed,
    };
};
