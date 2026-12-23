import React, { createContext, useContext, useEffect, useState } from 'react';
import {
    ArrowDownToLine,
    BookOpen,
    ChevronRight,
    Cog,
    Copy,
    Database,
    Eye,
    FileCode2,
    FileUp,
    Folder,
    Hash,
    KeyRound,
    Layers,
    Layers3,
    Loader2,
    Rows3,
    SquareFunction,
    SquareTerminal,
    Table2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { DatabaseType } from '@/lib/domain/database-type';
import type {
    CatalogItem,
    CatalogKind,
    CatalogRef,
} from '@/lib/desktop/desktop-bridge';
import type { ConnectionProfile } from '@/lib/desktop/connection-profiles';
import {
    getCatalogEntry,
    loadCatalog,
    useCatalogEntry,
} from '@/lib/desktop/query/catalog-store';
import {
    ensurePassword,
    isAuthFailure,
    requestPassword,
} from '@/lib/desktop/password-prompt';
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
} from '@/components/context-menu/context-menu';
import { desktopBridge } from '@/lib/desktop/desktop-bridge';
import { toProjectConnection } from '@/lib/desktop/project/project-file';
import { queryConnection } from '@/lib/desktop/query/query-connection';
import { useObjectActions, type TreeObject } from './use-object-actions';
import { ImportDataDialog } from './import-data-dialog';

interface TreeContextValue {
    profile: ConnectionProfile;
    databaseType: DatabaseType;
    filter: string;
    actions: ReturnType<typeof useObjectActions>;
    /** 只读连接、网页版为 undefined：不提供导入数据 */
    importData?: (object: TreeObject) => void;
}

const TreeContext = createContext<TreeContextValue | null>(null);
const useTree = () => useContext(TreeContext)!;

// 库下面还有模式（schema）这一层的数据库。
const hasSchemas = (type: DatabaseType) =>
    type === DatabaseType.POSTGRESQL ||
    type === DatabaseType.COCKROACHDB ||
    type === DatabaseType.SQL_SERVER;

const GROUPS: { kind: CatalogKind; label: string }[] = [
    { kind: 'table', label: '表' },
    { kind: 'view', label: '视图' },
    { kind: 'materializedView', label: '物化视图' },
    { kind: 'dictionary', label: '字典' },
    { kind: 'function', label: '函数' },
    { kind: 'procedure', label: '存储过程' },
];

const ICONS: Partial<Record<CatalogKind, React.FC<{ className?: string }>>> = {
    database: Database,
    schema: Layers,
    table: Table2,
    view: Eye,
    materializedView: Layers3,
    dictionary: BookOpen,
    function: SquareFunction,
    procedure: Cog,
    index: Hash,
};

const formatRows = (rows?: number) => {
    if (rows === undefined) return undefined;
    if (rows >= 1e8) return `约 ${(rows / 1e8).toFixed(1)} 亿行`;
    if (rows >= 1e4) return `约 ${(rows / 1e4).toFixed(1)} 万行`;
    return `约 ${rows} 行`;
};

interface RowProps {
    depth: number;
    icon?: React.ReactNode;
    label: React.ReactNode;
    detail?: string;
    title?: string;
    expanded?: boolean;
    expandable?: boolean;
    onToggle?: () => void;
    onDoubleClick?: () => void;
}

const Row: React.FC<RowProps> = ({
    depth,
    icon,
    label,
    detail,
    title,
    expanded,
    expandable,
    onToggle,
    onDoubleClick,
}) => (
    <div
        role="treeitem"
        aria-expanded={expandable ? !!expanded : undefined}
        title={title}
        className="flex h-6 cursor-default select-none items-center gap-1 rounded-sm pr-1 text-xs hover:bg-accent"
        style={{ paddingLeft: depth * 12 + 2 }}
        onClick={onToggle}
        onDoubleClick={onDoubleClick}
    >
        <ChevronRight
            className={cn(
                'size-3 shrink-0 text-muted-foreground transition-transform',
                expanded && 'rotate-90',
                !expandable && 'invisible'
            )}
        />
        {icon ? (
            <span className="shrink-0 text-muted-foreground [&>svg]:size-3.5">
                {icon}
            </span>
        ) : null}
        <span className="truncate">{label}</span>
        {detail ? (
            <span className="ml-1 truncate text-muted-foreground">
                {detail}
            </span>
        ) : null}
    </div>
);

const Status: React.FC<{
    depth: number;
    status: 'loading' | 'error' | 'empty';
    error?: string;
    onRetry?: () => void;
}> = ({ depth, status, error, onRetry }) => (
    <div
        className="flex min-h-6 items-center gap-1.5 py-0.5 text-xs text-muted-foreground"
        style={{ paddingLeft: depth * 12 + 16 }}
    >
        {status === 'loading' ? (
            <>
                <Loader2 className="size-3 animate-spin" />
                正在读取…
            </>
        ) : status === 'empty' ? (
            '（空）'
        ) : (
            <span className="text-red-600">
                {error}{' '}
                <button type="button" className="underline" onClick={onRetry}>
                    {isAuthFailure(error) ? '填写密码' : '重试'}
                </button>
            </span>
        )}
    </div>
);

/** 读取节点的子节点；展开后才读。 */
const useChildren = (node: CatalogRef, open: boolean) => {
    const { profile, databaseType } = useTree();
    const entry = useCatalogEntry(profile.id, node);
    const key = JSON.stringify(node);
    // 刷新、改连接后缓存被清掉：展开着的节点要重新读取。
    const missing = !getCatalogEntry(profile.id, node);
    useEffect(() => {
        if (!open || !missing) return;
        // 取消填写密码也照常读取，失败后在节点下给出“填写密码”。
        void ensurePassword(databaseType, profile).then(() =>
            loadCatalog(databaseType, profile, node)
        );
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, key, databaseType, profile, missing]);
    const retry = () => {
        if (!isAuthFailure(entry.error)) {
            loadCatalog(databaseType, profile, node, { force: true });
            return;
        }
        void requestPassword(databaseType, profile, true).then((ok) => {
            if (ok) loadCatalog(databaseType, profile, node, { force: true });
        });
    };
    return { entry, retry };
};

const Children: React.FC<{
    node: CatalogRef;
    depth: number;
    render: (items: CatalogItem[]) => React.ReactNode;
}> = ({ node, depth, render }) => {
    const { entry, retry } = useChildren(node, true);
    if (entry.status === 'error') {
        return (
            <Status
                depth={depth}
                status="error"
                error={entry.error}
                onRetry={retry}
            />
        );
    }
    if (entry.status === 'loading' && !entry.items.length) {
        return <Status depth={depth} status="loading" />;
    }
    if (!entry.items.length) return <Status depth={depth} status="empty" />;
    return <>{render(entry.items)}</>;
};

const ColumnRow: React.FC<{ item: CatalogItem; depth: number }> = ({
    item,
    depth,
}) => (
    <Row
        depth={depth}
        icon={
            item.kind === 'index' ? (
                <Hash />
            ) : item.primaryKey ? (
                <KeyRound className="text-amber-600" />
            ) : (
                <Rows3 />
            )
        }
        label={item.name}
        detail={item.detail}
        title={[
            item.name,
            item.detail,
            item.kind === 'column' ? (item.notNull ? '非空' : '可空') : '',
            item.kind === 'index' && item.unique ? '唯一' : '',
            item.comment,
        ]
            .filter(Boolean)
            .join('  ')}
    />
);

const ObjectNode: React.FC<{
    item: CatalogItem;
    parent: CatalogRef;
    depth: number;
}> = ({ item, parent, depth }) => {
    const { actions, importData } = useTree();
    const [open, setOpen] = useState(false);
    const object: TreeObject = {
        kind: item.kind,
        database: parent.database,
        schema: parent.schema,
        name: item.name,
        oid: item.oid,
    };
    const relation =
        item.kind === 'table' ||
        item.kind === 'view' ||
        item.kind === 'materializedView';
    const Icon = ICONS[item.kind] ?? Table2;
    const detail =
        item.kind === 'function' || item.kind === 'procedure'
            ? item.detail
            : formatRows(item.rows);

    return (
        <>
            <ContextMenu>
                <ContextMenuTrigger asChild>
                    <div data-object={item.name}>
                        <Row
                            depth={depth}
                            icon={<Icon />}
                            label={item.name}
                            detail={detail}
                            title={[item.name, item.comment, item.detail]
                                .filter(Boolean)
                                .join('\n')}
                            expandable={relation}
                            expanded={open}
                            onToggle={() => relation && setOpen((v) => !v)}
                            onDoubleClick={() =>
                                relation
                                    ? actions.browse(object)
                                    : actions.showDdl(object)
                            }
                        />
                    </div>
                </ContextMenuTrigger>
                <ContextMenuContent className="w-48">
                    {relation ? (
                        <>
                            <ContextMenuItem
                                onClick={() => actions.queryTop(object)}
                            >
                                <SquareTerminal className="mr-2 size-4" />
                                查询前 1000 行
                            </ContextMenuItem>
                            <ContextMenuItem
                                onClick={() => actions.browse(object)}
                            >
                                <Table2 className="mr-2 size-4" />
                                浏览数据
                            </ContextMenuItem>
                            <ContextMenuSeparator />
                        </>
                    ) : null}
                    <ContextMenuItem onClick={() => actions.showDdl(object)}>
                        <FileCode2 className="mr-2 size-4" />
                        {relation ? '查看 DDL' : '查看定义'}
                    </ContextMenuItem>
                    {relation ? (
                        <>
                            <ContextMenuItem
                                onClick={() =>
                                    actions.template(object, 'select')
                                }
                            >
                                生成 SELECT 模板
                            </ContextMenuItem>
                            {item.kind === 'table' ? (
                                <ContextMenuItem
                                    onClick={() =>
                                        actions.template(object, 'insert')
                                    }
                                >
                                    生成 INSERT 模板
                                </ContextMenuItem>
                            ) : null}
                            {item.kind === 'table' && importData ? (
                                <ContextMenuItem
                                    onClick={() => importData(object)}
                                    data-testid="tree-import-data"
                                >
                                    <FileUp className="mr-2 size-4" />
                                    导入数据…
                                </ContextMenuItem>
                            ) : null}
                            <ContextMenuSeparator />
                            <ContextMenuItem
                                disabled={!actions.canImport(object)}
                                onClick={() => actions.importToDiagram(object)}
                            >
                                <ArrowDownToLine className="mr-2 size-4" />
                                导入到关系图
                            </ContextMenuItem>
                        </>
                    ) : null}
                    <ContextMenuItem onClick={() => actions.copyName(object)}>
                        <Copy className="mr-2 size-4" />
                        复制名称
                    </ContextMenuItem>
                </ContextMenuContent>
            </ContextMenu>
            {open ? (
                <Children
                    node={object}
                    depth={depth + 1}
                    render={(items) => {
                        const columns = items.filter(
                            (i) => i.kind === 'column'
                        );
                        const indexes = items.filter((i) => i.kind === 'index');
                        return (
                            <>
                                {columns.map((c) => (
                                    <ColumnRow
                                        key={`c:${c.name}`}
                                        item={c}
                                        depth={depth + 1}
                                    />
                                ))}
                                {indexes.length ? (
                                    <Group
                                        label="索引"
                                        count={indexes.length}
                                        depth={depth + 1}
                                    >
                                        {indexes.map((i) => (
                                            <ColumnRow
                                                key={`i:${i.name}`}
                                                item={i}
                                                depth={depth + 2}
                                            />
                                        ))}
                                    </Group>
                                ) : null}
                            </>
                        );
                    }}
                />
            ) : null}
        </>
    );
};

const Group: React.FC<
    React.PropsWithChildren<{
        label: string;
        count: number;
        depth: number;
        defaultOpen?: boolean;
    }>
> = ({ label, count, depth, defaultOpen = false, children }) => {
    const [open, setOpen] = useState(defaultOpen);
    return (
        <>
            <Row
                depth={depth}
                icon={<Folder />}
                label={label}
                detail={String(count)}
                expandable
                expanded={open}
                onToggle={() => setOpen((v) => !v)}
            />
            {open ? children : null}
        </>
    );
};

/** 库（MySQL、ClickHouse）或模式（PostgreSQL）下的对象，按类型分组。 */
const ObjectGroups: React.FC<{
    items: CatalogItem[];
    parent: CatalogRef;
    depth: number;
}> = ({ items, parent, depth }) => {
    const { filter } = useTree();
    const needle = filter.trim().toLowerCase();
    const shown = needle
        ? items.filter((i) => i.name.toLowerCase().includes(needle))
        : items;
    if (needle && !shown.length) {
        return (
            <div
                className="py-0.5 text-xs text-muted-foreground"
                style={{ paddingLeft: depth * 12 + 16 }}
            >
                没有匹配的对象
            </div>
        );
    }
    return (
        <>
            {GROUPS.map(({ kind, label }) => {
                const list = shown.filter((i) => i.kind === kind);
                if (!list.length) return null;
                return (
                    <Group
                        key={`${kind}:${needle ? 'f' : ''}`}
                        label={label}
                        count={list.length}
                        depth={depth}
                        defaultOpen={kind === 'table' || !!needle}
                    >
                        {list.map((item) => (
                            <ObjectNode
                                key={`${item.kind}:${item.name}:${item.oid ?? ''}`}
                                item={item}
                                parent={parent}
                                depth={depth + 1}
                            />
                        ))}
                    </Group>
                );
            })}
        </>
    );
};

const ContainerNode: React.FC<{
    item: CatalogItem;
    node: CatalogRef;
    depth: number;
    defaultOpen: boolean;
}> = ({ item, node, depth, defaultOpen }) => {
    const { databaseType, actions } = useTree();
    const [open, setOpen] = useState(defaultOpen);
    const Icon = ICONS[item.kind] ?? Database;
    const schemas = item.kind === 'database' && hasSchemas(databaseType);
    return (
        <>
            <ContextMenu>
                <ContextMenuTrigger asChild>
                    <div data-object={item.name}>
                        <Row
                            depth={depth}
                            icon={<Icon />}
                            label={item.name}
                            expandable
                            expanded={open}
                            onToggle={() => setOpen((v) => !v)}
                        />
                    </div>
                </ContextMenuTrigger>
                <ContextMenuContent className="w-40">
                    <ContextMenuItem onClick={() => actions.newQuery(node)}>
                        <SquareTerminal className="mr-2 size-4" />
                        新建查询
                    </ContextMenuItem>
                </ContextMenuContent>
            </ContextMenu>
            {open ? (
                <Children
                    node={node}
                    depth={depth + 1}
                    render={(items) =>
                        schemas ? (
                            items.map((schema) => (
                                <ContainerNode
                                    key={schema.name}
                                    item={schema}
                                    node={{
                                        kind: 'schema',
                                        database: node.database,
                                        schema: schema.name,
                                    }}
                                    depth={depth + 1}
                                    defaultOpen={
                                        items.length === 1 ||
                                        schema.name === 'public'
                                    }
                                />
                            ))
                        ) : (
                            <ObjectGroups
                                items={items}
                                parent={node}
                                depth={depth + 1}
                            />
                        )
                    }
                />
            ) : null}
        </>
    );
};

export interface ObjectTreeProps {
    profile: ConnectionProfile;
    databaseType: DatabaseType;
    filter: string;
}

export const ObjectTree: React.FC<ObjectTreeProps> = ({
    profile,
    databaseType,
    filter,
}) => {
    const actions = useObjectActions(profile);
    const [importing, setImporting] = useState<TreeObject>();
    const saved = toProjectConnection(profile);
    const importData =
        desktopBridge?.imports && !saved.readOnly ? setImporting : undefined;
    return (
        <TreeContext.Provider
            value={{ profile, databaseType, filter, actions, importData }}
        >
            {importing ? (
                <ImportDataDialog
                    open
                    onOpenChange={(o) => !o && setImporting(undefined)}
                    databaseType={databaseType}
                    connection={queryConnection(
                        databaseType,
                        profile,
                        importing.database
                    )}
                    table={{
                        database: importing.database,
                        schema: importing.schema,
                        name: importing.name,
                    }}
                    guard={{
                        env: saved.env,
                        readOnly: saved.readOnly,
                        name: saved.name,
                    }}
                />
            ) : null}
            <div role="tree" className="py-1">
                <Children
                    node={{ kind: 'connection' }}
                    depth={0}
                    render={(items) =>
                        items.map((db) => (
                            <ContainerNode
                                key={db.name}
                                item={db}
                                node={{ kind: 'database', database: db.name }}
                                depth={0}
                                defaultOpen={
                                    items.length === 1 ||
                                    db.name === profile.database
                                }
                            />
                        ))
                    }
                />
            </div>
        </TreeContext.Provider>
    );
};
