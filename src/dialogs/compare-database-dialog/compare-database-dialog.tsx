import React, {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from 'react';
import { useReactFlow } from '@xyflow/react';
import { Search, Settings2 } from 'lucide-react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogTitle,
} from '@/components/dialog/dialog';
import { Button } from '@/components/button/button';
import { Checkbox } from '@/components/checkbox/checkbox';
import { Input } from '@/components/input/input';
import { Spinner } from '@/components/spinner/spinner';
import { useChartDB } from '@/hooks/use-chartdb';
import { useDialog } from '@/hooks/use-dialog';
import { useLayout } from '@/hooks/use-layout';
import { useDiff } from '@/context/diff-context/use-diff';
import { useAlert } from '@/context/alert-context/alert-context';
import { cn } from '@/lib/utils';
import { databaseTypeToLabelMap } from '@/lib/databases';
import type { Diagram } from '@/lib/domain/diagram';
import type { DBTable } from '@/lib/domain/db-table';
import type { ImportMetadataScripts } from '@/lib/data/import-metadata/scripts/scripts';
import { loadDatabaseMetadata } from '@/lib/data/import-metadata/metadata-types/database-metadata';
import { loadFromDatabaseMetadata } from '@/lib/data/import-metadata/import';
import {
    desktopBridge,
    supportsDirectConnect,
    type DatabaseConnection,
} from '@/lib/desktop/desktop-bridge';
import {
    cleanIpcError,
    getLastUsedProfileId,
    isProductionProfile,
    looksLikeProduction,
    profileToConnection,
    setLastUsedProfileId,
    useConnectionProfiles,
    useConnectionStatus,
    type ConnectionProfile,
} from '@/lib/desktop/connection-profiles';
import {
    applyDatabaseToDiagram,
    buildAlignedDiagram,
    compareSchemas,
    generateMigrationSQL,
    generateMigrationStatements,
    listTableDiffRows,
    renderStatement,
    type CompareOptions,
    type MigrationStatement,
    type TableDiffRow,
    type TableDiffStatus,
} from '@/lib/desktop/schema-compare';
import { ConnectionEditDialog } from '@/pages/editor-page/side-panel/connections-section/connection-edit-dialog';
import type { BaseDialogProps } from '../common/base-dialog-props';
import { CompareDetail } from './compare-detail';
import { SyncToDatabaseDialog } from './sync-to-database-dialog';
import { describeRow, splitComment, statusText } from './compare-text';
import { askAi } from '@/pages/editor-page/ai-panel/ai-panel-store';
import { useAiEntryAvailable } from '@/pages/editor-page/ai-panel/ai-entry';

const AI_REVIEW_MAX_CHARS = 100000;

export interface CompareDatabaseDialogProps extends BaseDialogProps {}

interface ScanResult {
    db: Diagram;
    databaseName?: string;
    connection: DatabaseConnection;
    scannedAt: Date;
}

type StatusFilter = 'all' | 'diff' | TableDiffStatus;

const statusFilterText: Record<StatusFilter, string> = {
    all: '全部',
    diff: '有差异（全部）',
    changed: '有差异',
    designOnly: '仅模型有',
    dbOnly: '仅数据库有',
    same: '一致',
};

const resultClass: Record<TableDiffStatus, string> = {
    same: 'text-muted-foreground',
    changed: 'text-orange-500',
    designOnly: 'text-red-600',
    dbOnly: 'text-green-600',
};

const describeProfile = (profile: ConnectionProfile) =>
    `${profile.host}${profile.port ? `:${profile.port}` : ''}${
        profile.database ? ` / ${profile.database}` : ''
    }`;

const toolbarButton = 'h-7 px-2.5 text-xs';

export const CompareDatabaseDialog: React.FC<CompareDatabaseDialogProps> = ({
    dialog,
}) => {
    const {
        currentDiagram,
        databaseType,
        loadDiagramFromData,
        updateDiagramData,
    } = useChartDB();
    const { calculateDiff, resetDiff } = useDiff();
    const { fitView } = useReactFlow();
    const { closeCompareDatabaseDialog, openCompareDatabaseDialog } =
        useDialog();
    const { selectSidebarSection, showSidePanel } = useLayout();
    const { showAlert } = useAlert();
    const aiAvailable = useAiEntryAvailable();
    const profiles = useConnectionProfiles(databaseType);
    const connectionStatus = useConnectionStatus(databaseType, profiles);

    const [scripts, setScripts] = useState<ImportMetadataScripts | null>(null);
    const [profileId, setProfileId] = useState<string>();
    const [passwords, setPasswords] = useState<Record<string, string>>({});
    const [editingConnection, setEditingConnection] = useState<{
        open: boolean;
        profile?: ConnectionProfile;
    }>({ open: false });

    const [scan, setScan] = useState<ScanResult>();
    const [scanning, setScanning] = useState(false);
    const [error, setError] = useState<string>();
    const [mode, setMode] = useState<'standard' | 'advanced'>('standard');
    const [options, setOptions] = useState<CompareOptions>({});
    const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
    const [search, setSearch] = useState('');
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [detailKey, setDetailKey] = useState<string>();
    const [message, setMessage] = useState<{ ok: boolean; text: string }>();
    const [undoDiagram, setUndoDiagram] = useState<Diagram | null>(null);
    const [busy, setBusy] = useState(false);
    const [syncDb, setSyncDb] = useState<{
        open: boolean;
        title: string;
        statements: MigrationStatement[];
    }>({ open: false, title: '', statements: [] });
    const [highlighting, setHighlighting] = useState(false);
    const originalDiagramRef = useRef<Diagram | null>(null);

    const supported = supportsDirectConnect(databaseType);
    const profile = profiles.find((p) => p.id === profileId);

    useEffect(() => {
        if (!dialog.open || scripts) return;
        import('@/lib/data/import-metadata/scripts/scripts').then((module) =>
            setScripts(module.importMetadataScripts)
        );
    }, [dialog.open, scripts]);

    // The connections panel marks the profile to compare with as last used.
    useEffect(() => {
        if (!dialog.open) return;
        const lastUsed = getLastUsedProfileId(databaseType);
        setProfileId((current) => {
            const wanted = lastUsed ?? current;
            if (wanted && profiles.some((p) => p.id === wanted)) return wanted;
            return profiles[0]?.id;
        });
    }, [dialog.open, databaseType, profiles]);

    useEffect(() => {
        setScan(undefined);
        setUndoDiagram(null);
        setSelected(new Set());
        setDetailKey(undefined);
        if (
            originalDiagramRef.current &&
            originalDiagramRef.current.id !== currentDiagram.id
        ) {
            originalDiagramRef.current = null;
            setHighlighting(false);
            resetDiff();
        }
    }, [currentDiagram.id, resetDiff]);

    const query = useMemo(
        () =>
            scripts?.[databaseType]?.({
                databaseEdition: currentDiagram.databaseEdition,
            }) ?? '',
        [scripts, databaseType, currentDiagram.databaseEdition]
    );

    const baseDiagram = useCallback(
        () => originalDiagramRef.current ?? currentDiagram,
        [currentDiagram]
    );

    const comparison = useMemo(
        () =>
            scan
                ? compareSchemas({
                      design: originalDiagramRef.current ?? currentDiagram,
                      db: scan.db,
                      ...options,
                  })
                : undefined,
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [scan, currentDiagram, options, highlighting]
    );
    const rows = useMemo(
        () => (comparison ? listTableDiffRows(comparison) : []),
        [comparison]
    );
    const statements = useMemo(
        () => (comparison ? generateMigrationStatements(comparison) : []),
        [comparison]
    );

    const counts = useMemo(() => {
        const result: Record<TableDiffStatus, number> = {
            same: 0,
            changed: 0,
            designOnly: 0,
            dbOnly: 0,
        };
        rows.forEach((row) => result[row.status]++);
        return result;
    }, [rows]);

    const visibleRows = useMemo(() => {
        const keyword = search.trim().toLowerCase();
        return rows.filter((row) => {
            if (statusFilter === 'diff' && row.status === 'same') return false;
            if (
                statusFilter !== 'all' &&
                statusFilter !== 'diff' &&
                row.status !== statusFilter
            ) {
                return false;
            }
            if (!keyword) return true;
            return [
                row.label,
                row.design?.comments,
                row.db?.comments,
                row.design?.group,
            ].some((text) => text?.toLowerCase().includes(keyword));
        });
    }, [rows, statusFilter, search]);

    // Drop selections that no longer point at a row with differences.
    useEffect(() => {
        setSelected((prev) => {
            const valid = new Set(
                rows.filter((r) => r.status !== 'same').map((r) => r.key)
            );
            const next = new Set([...prev].filter((key) => valid.has(key)));
            return next.size === prev.size ? prev : next;
        });
    }, [rows]);

    const detailRow = useMemo(() => {
        if (!detailKey) return undefined;
        const direct = rows.find((r) => r.key === detailKey);
        if (direct) return direct;
        // A database-only table that was just added to the model.
        if (detailKey.startsWith('db:')) {
            const dbId = detailKey.slice(3);
            return rows.find((r) => r.db?.id === dbId);
        }
        return undefined;
    }, [rows, detailKey]);

    useEffect(() => {
        if (detailKey && rows.length && !detailRow) setDetailKey(undefined);
    }, [detailKey, detailRow, rows.length]);

    const selectedRows = rows.filter((r) => selected.has(r.key));
    const statementsFor = useCallback(
        (keys: Set<string>) => statements.filter((s) => keys.has(s.key)),
        [statements]
    );
    const executableCount = (keys: Set<string>) =>
        statementsFor(keys).filter((s) => s.executable).length;

    const resolveConnection =
        useCallback(async (): Promise<DatabaseConnection | null> => {
            if (!profile) return null;
            return profileToConnection(
                databaseType,
                profile,
                passwords[profile.id]
            );
        }, [databaseType, profile, passwords]);

    const runScan = useCallback(async () => {
        if (!desktopBridge || !query) return;
        setScanning(true);
        setError(undefined);
        setMessage(undefined);
        try {
            const connection = await resolveConnection();
            if (!connection) throw new Error('请先选择要对比的数据库连接');
            const raw = await desktopBridge.fetchMetadata({
                databaseType,
                connection,
                query,
            });
            const databaseMetadata = loadDatabaseMetadata(raw);
            const db = await loadFromDatabaseMetadata({
                databaseType,
                databaseMetadata,
                databaseEdition: currentDiagram.databaseEdition,
            });
            setScan({
                db,
                databaseName: databaseMetadata.database_name,
                connection,
                scannedAt: new Date(),
            });
            if (profile) setLastUsedProfileId(databaseType, profile.id);
        } catch (e) {
            setError(cleanIpcError(e));
        } finally {
            setScanning(false);
        }
    }, [
        query,
        resolveConnection,
        databaseType,
        currentDiagram.databaseEdition,
        profile,
    ]);

    const changeProfile = (id: string) => {
        setProfileId(id);
        setScan(undefined);
        setSelected(new Set());
        setDetailKey(undefined);
        setError(undefined);
        setMessage(undefined);
    };

    const exitHighlight = useCallback(() => {
        if (originalDiagramRef.current) {
            loadDiagramFromData(originalDiagramRef.current);
            originalDiagramRef.current = null;
        }
        resetDiff();
        setHighlighting(false);
    }, [loadDiagramFromData, resetDiff]);

    const startHighlight = useCallback(() => {
        if (!comparison) return;
        const original = baseDiagram();
        if (originalDiagramRef.current) {
            resetDiff();
            loadDiagramFromData(original);
        }
        originalDiagramRef.current = original;
        calculateDiff({
            diagram: original,
            newDiagram: buildAlignedDiagram(comparison),
        });
        setHighlighting(true);
        closeCompareDatabaseDialog();
        setTimeout(
            () => fitView({ duration: 500, padding: 0.1, maxZoom: 0.8 }),
            300
        );
    }, [
        comparison,
        baseDiagram,
        resetDiff,
        loadDiagramFromData,
        calculateDiff,
        closeCompareDatabaseDialog,
        fitView,
    ]);

    const applyToModel = useCallback(
        async (keys: Set<string>) => {
            if (!scan || keys.size === 0) return;
            setBusy(true);
            try {
                const base = baseDiagram();
                if (originalDiagramRef.current) {
                    resetDiff();
                    originalDiagramRef.current = null;
                    setHighlighting(false);
                }
                const fresh = compareSchemas({
                    design: base,
                    db: scan.db,
                    ...options,
                });
                const next = applyDatabaseToDiagram(
                    fresh,
                    buildAlignedDiagram(fresh),
                    keys
                );
                await updateDiagramData(next, { forceUpdateStorage: true });
                setUndoDiagram(base);
                setSelected((prev) => {
                    const rest = new Set(prev);
                    keys.forEach((key) => rest.delete(key));
                    return rest;
                });
                setMessage({
                    ok: true,
                    text: `已把 ${keys.size} 张表同步到模型，可以点击“撤销同步到模型”恢复。`,
                });
            } catch (e) {
                setMessage({ ok: false, text: cleanIpcError(e) });
            } finally {
                setBusy(false);
            }
        },
        [scan, baseDiagram, resetDiff, options, updateDiagramData]
    );

    const syncToModel = (targetRows: TableDiffRow[]) => {
        const keys = new Set(
            targetRows.filter((r) => r.status !== 'same').map((r) => r.key)
        );
        if (keys.size === 0) return;
        const removing = targetRows.filter((r) => r.status === 'designOnly');
        if (removing.length) {
            showAlert({
                title: '同步到模型',
                description: `其中 ${removing.length} 张表在数据库中不存在，同步后会从模型中删除（${removing
                    .slice(0, 5)
                    .map((r) => r.label)
                    .join(
                        '、'
                    )}${removing.length > 5 ? ' 等' : ''}）。可以通过“撤销同步到模型”恢复。确定继续吗？`,
                actionLabel: '继续同步',
                closeLabel: '取消',
                onAction: () => void applyToModel(keys),
            });
            return;
        }
        void applyToModel(keys);
    };

    const undoSync = useCallback(async () => {
        if (!undoDiagram) return;
        setBusy(true);
        try {
            await updateDiagramData(
                { ...undoDiagram, updatedAt: new Date() },
                { forceUpdateStorage: true }
            );
            setUndoDiagram(null);
            setMessage({ ok: true, text: '已撤销同步到模型。' });
        } finally {
            setBusy(false);
        }
    }, [undoDiagram, updateDiagramData]);

    const syncToDatabase = (targetRows: TableDiffRow[], title: string) => {
        const keys = new Set(targetRows.map((r) => r.key));
        setSyncDb({ open: true, title, statements: statementsFor(keys) });
    };

    const downloadSql = useCallback(() => {
        if (!comparison) return;
        const sql = generateMigrationSQL(comparison, {
            databaseName: scan?.databaseName,
            keys: selected.size ? selected : undefined,
        });
        const blob = new Blob([sql], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${currentDiagram.name}-增量DDL.sql`.replace(
            /[\\/:*?"<>|]/g,
            '_'
        );
        link.click();
        URL.revokeObjectURL(url);
    }, [comparison, scan?.databaseName, selected, currentDiagram.name]);

    const reviewWithAi = (list: MigrationStatement[]) => {
        const body = list
            .filter((s) => s.sql || s.note)
            .map(renderStatement)
            .join('\n\n');
        const sql = [
            `-- 数据库：${databaseTypeToLabelMap[databaseType]}${isProd ? '（生产环境）' : ''}`,
            body.length > AI_REVIEW_MAX_CHARS
                ? `${body.slice(0, AI_REVIEW_MAX_CHARS)}\n-- （内容过长，后面的语句已省略）`
                : body,
        ].join('\n\n');
        setSyncDb((prev) => ({ ...prev, open: false }));
        closeCompareDatabaseDialog();
        askAi({
            text: '请审查附件里的增量 DDL：逐条用通俗语言说明它对已有数据和线上服务的影响，重点指出可能丢数据、执行失败或长时间锁表的语句，并给出更安全的执行方式（例如先补数据再加约束、分批执行、使用在线 DDL 工具、安排在低峰期）。语句上方的「高风险」「注意」注释是本地规则的判断，请核对并补充遗漏。只做分析，不要提交变更提案。',
            send: true,
            files: [{ name: '增量DDL.sql', text: sql }],
        });
    };

    const selectableVisible = visibleRows.filter((r) => r.status !== 'same');
    const allVisibleSelected =
        selectableVisible.length > 0 &&
        selectableVisible.every((r) => selected.has(r.key));
    const toggleAllVisible = (checked: boolean) =>
        setSelected((prev) => {
            const next = new Set(prev);
            selectableVisible.forEach((r) =>
                checked ? next.add(r.key) : next.delete(r.key)
            );
            return next;
        });
    const toggleRow = (key: string, checked: boolean) =>
        setSelected((prev) => {
            const next = new Set(prev);
            if (checked) next.add(key);
            else next.delete(key);
            return next;
        });

    const connection = scan?.connection;
    const target = connection
        ? `「${connection.name ?? connection.host}」${connection.host}${
              connection.port ? `:${connection.port}` : ''
          }${connection.database ? `/${connection.database}` : ''}`
        : '';
    const scannedProfile = connection?.ref
        ? profiles.find((p) => p.id === connection.ref?.id)
        : profile;
    const isProd = scannedProfile
        ? isProductionProfile(scannedProfile)
        : looksLikeProduction(connection?.name);
    const needsPassword =
        !!profile && !connectionStatus[profile.id]?.hasPassword;
    const diffTotal = counts.changed + counts.designOnly + counts.dbOnly;

    const manageConnections = () => {
        closeCompareDatabaseDialog();
        selectSidebarSection('connections');
        showSidePanel();
    };

    const renderEnvironmentBar = () => (
        <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">当前数据库环境：</span>
            {profiles.length ? (
                <select
                    className={cn(
                        'h-8 min-w-48 rounded-md border bg-background px-2 text-sm',
                        isProd && 'border-red-400 text-red-600'
                    )}
                    value={profileId ?? ''}
                    disabled={scanning || busy}
                    onChange={(e) => changeProfile(e.target.value)}
                    data-testid="compare-connection-select"
                >
                    {profiles.map((p) => (
                        <option key={p.id} value={p.id}>
                            {p.name}
                        </option>
                    ))}
                </select>
            ) : (
                <span className="text-red-600">当前项目还没有数据库连接</span>
            )}
            {profile ? (
                <span className="text-xs text-muted-foreground">
                    {describeProfile(profile)}
                </span>
            ) : null}
            {isProd ? (
                <span className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-medium text-white">
                    生产环境
                </span>
            ) : null}
            {needsPassword ? (
                <Input
                    type="password"
                    className="h-8 w-40"
                    placeholder="数据库密码"
                    value={passwords[profile.id] ?? ''}
                    onChange={(e) =>
                        setPasswords((prev) => ({
                            ...prev,
                            [profile.id]: e.target.value,
                        }))
                    }
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') void runScan();
                    }}
                    data-testid="compare-password"
                />
            ) : null}
            <Button
                type="button"
                variant="link"
                className="h-7 px-1 text-xs"
                onClick={() => setEditingConnection({ open: true })}
            >
                新建连接
            </Button>
            {profile ? (
                <Button
                    type="button"
                    variant="link"
                    className="h-7 px-1 text-xs"
                    onClick={() =>
                        setEditingConnection({ open: true, profile })
                    }
                >
                    编辑连接
                </Button>
            ) : null}
            <Button
                type="button"
                variant="link"
                className="h-7 px-1 text-xs"
                onClick={manageConnections}
            >
                管理连接
            </Button>
            <div className="flex-1" />
            <div className="flex rounded-md border p-0.5 text-xs">
                {(
                    [
                        ['standard', '标准比较'],
                        ['advanced', '高级比较'],
                    ] as const
                ).map(([value, label]) => (
                    <button
                        key={value}
                        type="button"
                        className={cn(
                            'rounded px-3 py-1',
                            mode === value
                                ? 'bg-primary text-primary-foreground'
                                : 'text-muted-foreground hover:text-foreground'
                        )}
                        onClick={() => setMode(value)}
                    >
                        {label}
                    </button>
                ))}
            </div>
        </div>
    );

    const renderAdvancedOptions = () => (
        <div className="flex flex-wrap items-center gap-4 rounded-md border bg-muted/40 px-3 py-2 text-xs">
            <Settings2 className="size-4 text-muted-foreground" />
            <span className="text-muted-foreground">比较规则：</span>
            {(
                [
                    ['ignoreCase', '表名、字段名忽略大小写'],
                    ['ignoreComments', '忽略表注释和字段注释'],
                    ['ignoreDefaults', '忽略字段默认值'],
                    ['ignoreIndexes', '忽略索引'],
                ] as const
            ).map(([key, label]) => (
                <label
                    key={key}
                    className="flex cursor-pointer items-center gap-1.5"
                >
                    <Checkbox
                        checked={!!options[key]}
                        onCheckedChange={(v) =>
                            setOptions((prev) => ({
                                ...prev,
                                [key]: v === true,
                            }))
                        }
                    />
                    {label}
                </label>
            ))}
            <span className="text-muted-foreground">
                修改规则后差异清单会立即重新计算，生成的同步 SQL
                也会按规则忽略对应差异。
            </span>
        </div>
    );

    const renderToolbar = () => {
        const selectedDiff = selectedRows.filter((r) => r.status !== 'same');
        const toDbCount = executableCount(new Set(selected));
        return (
            <div className="flex flex-wrap items-center gap-2">
                <Button
                    type="button"
                    className={toolbarButton}
                    disabled={!supported || !profile || !query || scanning}
                    onClick={() => void runScan()}
                    data-testid="compare-scan"
                >
                    {scanning ? <Spinner size="small" /> : null}
                    {scanning
                        ? '正在扫描...'
                        : scan
                          ? '重新扫描差异清单'
                          : '扫描差异清单'}
                </Button>
                <Button
                    type="button"
                    className={toolbarButton}
                    disabled={!scan || busy || selectedDiff.length === 0}
                    onClick={() =>
                        syncToDatabase(
                            selectedDiff,
                            `模型 → 数据库（${selectedDiff.length} 张表）`
                        )
                    }
                    title="把勾选表在模型中的结构执行到数据库（DROP 不会执行）"
                >
                    同步到数据库（{selectedDiff.length} 张表 / {toDbCount}{' '}
                    条语句）
                </Button>
                <Button
                    type="button"
                    className={toolbarButton}
                    disabled={!scan || busy || selectedDiff.length === 0}
                    onClick={() => syncToModel(selectedDiff)}
                    title="用数据库中的结构更新勾选的表（位置、颜色、分组保留）"
                >
                    同步到模型（{selectedDiff.length}）
                </Button>
                {undoDiagram ? (
                    <Button
                        type="button"
                        variant="outline"
                        className={toolbarButton}
                        disabled={busy}
                        onClick={() => void undoSync()}
                    >
                        撤销同步到模型
                    </Button>
                ) : null}
                <label className="flex cursor-pointer items-center gap-1.5 px-1 text-xs">
                    <Checkbox
                        checked={!!options.ignoreCase}
                        onCheckedChange={(v) =>
                            setOptions((prev) => ({
                                ...prev,
                                ignoreCase: v === true,
                            }))
                        }
                    />
                    忽略大小写
                </label>
                <Button
                    type="button"
                    className={toolbarButton}
                    disabled={!comparison}
                    onClick={downloadSql}
                    title="勾选了表时只导出勾选表的 SQL，否则导出全部差异"
                >
                    生成增量DDL
                </Button>
                {aiAvailable ? (
                    <Button
                        type="button"
                        variant="outline"
                        className={toolbarButton}
                        disabled={!comparison || !statements.length}
                        onClick={() =>
                            reviewWithAi(
                                selected.size
                                    ? statementsFor(selected)
                                    : statements
                            )
                        }
                        title="让 AI 逐条解释增量 DDL 的影响和风险；勾选了表时只审查勾选的表"
                    >
                        AI 风险审查
                    </Button>
                ) : null}
                <Button
                    type="button"
                    variant="outline"
                    className={toolbarButton}
                    disabled={!comparison}
                    onClick={startHighlight}
                >
                    在画布上高亮差异
                </Button>
                <Button
                    type="button"
                    variant={statusFilter === 'all' ? 'default' : 'outline'}
                    className={toolbarButton}
                    onClick={() => setStatusFilter('all')}
                >
                    显示全部
                </Button>
                <Button
                    type="button"
                    variant={statusFilter === 'diff' ? 'default' : 'outline'}
                    className={toolbarButton}
                    onClick={() => setStatusFilter('diff')}
                >
                    只显示差异
                </Button>
                <select
                    className="h-7 rounded-md border bg-background px-1.5 text-xs"
                    value={statusFilter}
                    onChange={(e) =>
                        setStatusFilter(e.target.value as StatusFilter)
                    }
                    aria-label="按结果筛选"
                >
                    {(Object.keys(statusFilterText) as StatusFilter[]).map(
                        (value) => (
                            <option key={value} value={value}>
                                {statusFilterText[value]}
                                {value === 'all'
                                    ? `（${rows.length}）`
                                    : value === 'diff'
                                      ? `（${diffTotal}）`
                                      : `（${counts[value]}）`}
                            </option>
                        )
                    )}
                </select>
                <div className="flex-1" />
                <div className="relative">
                    <Search className="absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        className="h-7 w-56 pl-7 text-xs"
                        placeholder="代码/名称"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                    />
                </div>
            </div>
        );
    };

    const sideCells = (table: DBTable | undefined, withGroup: boolean) => {
        const { title, description } = splitComment(table?.comments);
        return {
            group: withGroup ? (table?.group ?? '') : undefined,
            schema: table?.schema ?? '',
            name: table?.name ?? '',
            title,
            description,
            fields: table ? table.fields.length : '',
        };
    };

    const renderList = () => {
        if (!scan) {
            return (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
                    {!supported ? (
                        <span className="text-red-600">
                            当前模型的数据库类型是{' '}
                            {databaseTypeToLabelMap[databaseType]}
                            ，直连对比只支持
                            PostgreSQL、MySQL、MariaDB、ClickHouse、CockroachDB。
                        </span>
                    ) : profiles.length === 0 ? (
                        <>
                            <span>
                                当前项目还没有数据库连接，请先新建一个连接。
                            </span>
                            <Button
                                type="button"
                                size="sm"
                                onClick={() =>
                                    setEditingConnection({ open: true })
                                }
                            >
                                新建连接
                            </Button>
                        </>
                    ) : (
                        <span>请先执行“扫描差异清单”</span>
                    )}
                </div>
            );
        }
        const headCell =
            'whitespace-nowrap border-b px-2 py-1.5 text-left font-normal text-muted-foreground';
        const cell = 'max-w-[220px] truncate border-b px-2 py-1';
        return (
            <div className="min-h-0 flex-1 overflow-auto rounded-md border">
                <table
                    className="w-full border-collapse text-xs"
                    data-testid="compare-table"
                >
                    <thead className="sticky top-0 z-10 bg-background">
                        <tr>
                            <th
                                colSpan={3}
                                className="border-b px-2 py-1 text-center font-medium"
                            >
                                结果
                            </th>
                            <th
                                colSpan={6}
                                className="border-b border-l px-2 py-1 text-center font-medium text-primary"
                            >
                                模型表
                            </th>
                            <th
                                colSpan={5}
                                className="border-b border-l px-2 py-1 text-center font-medium text-red-600"
                            >
                                数据库表
                            </th>
                            <th
                                rowSpan={2}
                                className="border-b border-l px-2 py-1 text-center font-medium"
                            >
                                操作
                            </th>
                        </tr>
                        <tr>
                            <th className={cn(headCell, 'w-8')}>
                                <Checkbox
                                    checked={allVisibleSelected}
                                    disabled={selectableVisible.length === 0}
                                    onCheckedChange={(v) =>
                                        toggleAllVisible(v === true)
                                    }
                                    aria-label="全选有差异的表"
                                />
                            </th>
                            <th className={headCell}>序号</th>
                            <th className={headCell}>结果</th>
                            <th className={cn(headCell, 'border-l')}>分组</th>
                            <th className={headCell}>模式</th>
                            <th className={headCell}>代码</th>
                            <th className={headCell}>显示名称</th>
                            <th className={headCell}>说明</th>
                            <th className={headCell}>字段数</th>
                            <th className={cn(headCell, 'border-l')}>字段数</th>
                            <th className={headCell}>模式</th>
                            <th className={headCell}>代码</th>
                            <th className={headCell}>显示名称</th>
                            <th className={headCell}>说明</th>
                        </tr>
                    </thead>
                    <tbody>
                        {visibleRows.map((row, index) => {
                            const model = sideCells(row.design, true);
                            const db = sideCells(row.db, false);
                            const fieldCountDiff =
                                !!row.design &&
                                !!row.db &&
                                (row.fieldsDesignOnly > 0 ||
                                    row.fieldsDbOnly > 0);
                            const changedCell =
                                'bg-yellow-100 dark:bg-yellow-900/40';
                            const hint = describeRow(row);
                            return (
                                <tr
                                    key={row.key}
                                    className={cn(
                                        'hover:bg-accent/60',
                                        selected.has(row.key) && 'bg-accent/40'
                                    )}
                                    data-table-row={row.label}
                                    data-status={row.status}
                                >
                                    <td className="border-b px-2 py-1">
                                        <Checkbox
                                            checked={selected.has(row.key)}
                                            disabled={row.status === 'same'}
                                            onCheckedChange={(v) =>
                                                toggleRow(row.key, v === true)
                                            }
                                            aria-label={`勾选 ${row.label}`}
                                        />
                                    </td>
                                    <td className="border-b px-2 py-1 text-muted-foreground">
                                        {index + 1}
                                    </td>
                                    <td
                                        className={cn(
                                            'whitespace-nowrap border-b px-2 py-1 font-medium',
                                            resultClass[row.status]
                                        )}
                                        title={hint}
                                    >
                                        {statusText[row.status]}
                                    </td>
                                    <td
                                        className={cn(cell, 'border-l')}
                                        title={model.group}
                                    >
                                        {model.group}
                                    </td>
                                    <td className={cell}>{model.schema}</td>
                                    <td className={cell}>
                                        {row.design ? (
                                            <button
                                                type="button"
                                                className="text-primary hover:underline"
                                                onClick={() =>
                                                    setDetailKey(row.key)
                                                }
                                            >
                                                {model.name}
                                            </button>
                                        ) : null}
                                    </td>
                                    <td
                                        className={cn(
                                            cell,
                                            row.commentChanged && changedCell
                                        )}
                                        title={model.title}
                                    >
                                        {model.title}
                                    </td>
                                    <td
                                        className={cn(
                                            cell,
                                            row.commentChanged && changedCell
                                        )}
                                        title={model.description}
                                    >
                                        {model.description}
                                    </td>
                                    <td
                                        className={cn(
                                            cell,
                                            fieldCountDiff && changedCell
                                        )}
                                    >
                                        {model.fields}
                                    </td>
                                    <td
                                        className={cn(
                                            cell,
                                            'border-l',
                                            fieldCountDiff && changedCell
                                        )}
                                    >
                                        {db.fields}
                                    </td>
                                    <td className={cell}>{db.schema}</td>
                                    <td className={cell}>
                                        {row.db ? (
                                            <button
                                                type="button"
                                                className="text-primary hover:underline"
                                                onClick={() =>
                                                    setDetailKey(row.key)
                                                }
                                            >
                                                {db.name}
                                            </button>
                                        ) : null}
                                    </td>
                                    <td
                                        className={cn(
                                            cell,
                                            row.commentChanged && changedCell
                                        )}
                                        title={db.title}
                                    >
                                        {db.title}
                                    </td>
                                    <td
                                        className={cn(
                                            cell,
                                            row.commentChanged && changedCell
                                        )}
                                        title={db.description}
                                    >
                                        {db.description}
                                    </td>
                                    <td className="whitespace-nowrap border-b border-l px-2 py-1 text-center">
                                        <button
                                            type="button"
                                            className="text-primary hover:underline"
                                            onClick={() =>
                                                setDetailKey(row.key)
                                            }
                                            title={hint || '结构一致'}
                                            data-testid="view-detail"
                                        >
                                            查看
                                        </button>
                                    </td>
                                </tr>
                            );
                        })}
                        {visibleRows.length === 0 ? (
                            <tr>
                                <td
                                    colSpan={15}
                                    className="px-2 py-10 text-center text-muted-foreground"
                                >
                                    {rows.length
                                        ? '没有符合筛选条件的表'
                                        : '模型和数据库中都没有表'}
                                </td>
                            </tr>
                        ) : null}
                    </tbody>
                </table>
            </div>
        );
    };

    const renderStatusBar = () => (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            {scan ? (
                <span className="text-muted-foreground">
                    共 {rows.length} 张表：
                    <span className="text-orange-500">
                        有差异 {counts.changed}
                    </span>
                    ，
                    <span className="text-red-600">
                        仅模型有 {counts.designOnly}
                    </span>
                    ，
                    <span className="text-green-600">
                        仅数据库有 {counts.dbOnly}
                    </span>
                    ，一致 {counts.same}；已勾选 {selected.size} 张。 扫描时间：
                    {scan.scannedAt.toLocaleTimeString('zh-CN')}
                    {scan.databaseName ? `，数据库：${scan.databaseName}` : ''}
                </span>
            ) : null}
            {error ? (
                <span className="break-all text-red-600" role="alert">
                    扫描失败：{error}
                </span>
            ) : null}
            {message ? (
                <span
                    className={
                        message.ok ? 'text-green-600' : 'break-all text-red-600'
                    }
                >
                    {message.text}
                </span>
            ) : null}
        </div>
    );

    return (
        <>
            <Dialog
                {...dialog}
                onOpenChange={(open) => {
                    if (!open) closeCompareDatabaseDialog();
                }}
            >
                <DialogContent
                    className="flex h-screen w-screen max-w-none flex-col gap-3 p-4 sm:rounded-none"
                    showClose
                    onInteractOutside={(e) => e.preventDefault()}
                >
                    <div className="pr-8">
                        <DialogTitle className="text-base">
                            与数据库比较
                        </DialogTitle>
                        <DialogDescription className="text-xs">
                            用当前项目的模型和数据库实际结构逐表比较。可以勾选多张表批量同步，也可以点“查看”进入详情，在详情里双向同步。
                            DROP 语句只生成参考，永远不会自动执行。
                        </DialogDescription>
                    </div>
                    {renderEnvironmentBar()}
                    {mode === 'advanced' ? renderAdvancedOptions() : null}
                    {detailRow ? (
                        <CompareDetail
                            row={detailRow}
                            databaseType={databaseType}
                            sql={
                                comparison
                                    ? generateMigrationSQL(comparison, {
                                          databaseName: scan?.databaseName,
                                          keys: new Set([detailRow.key]),
                                      })
                                    : ''
                            }
                            executableCount={executableCount(
                                new Set([detailRow.key])
                            )}
                            busy={busy}
                            onBack={() => setDetailKey(undefined)}
                            onSyncToModel={() => syncToModel([detailRow])}
                            onSyncToDatabase={() =>
                                syncToDatabase(
                                    [detailRow],
                                    `模型 → 数据库：${detailRow.label}`
                                )
                            }
                        />
                    ) : (
                        <>
                            {renderToolbar()}
                            {renderList()}
                        </>
                    )}
                    {renderStatusBar()}
                </DialogContent>
            </Dialog>

            <SyncToDatabaseDialog
                open={syncDb.open}
                onOpenChange={(open) =>
                    setSyncDb((prev) => ({ ...prev, open }))
                }
                title={syncDb.title}
                statements={syncDb.statements}
                databaseType={databaseType}
                target={target}
                isProd={isProd}
                connectionName={connection?.name ?? connection?.host ?? ''}
                getConnection={resolveConnection}
                onExecuted={() => void runScan()}
                onAiReview={aiAvailable ? reviewWithAi : undefined}
            />

            <ConnectionEditDialog
                open={editingConnection.open}
                profile={editingConnection.profile}
                localStatus={
                    editingConnection.profile
                        ? connectionStatus[editingConnection.profile.id]
                        : undefined
                }
                databaseType={databaseType}
                onOpenChange={(open) =>
                    setEditingConnection((prev) => ({ ...prev, open }))
                }
            />

            {highlighting ? (
                <div className="fixed left-1/2 top-14 z-50 flex -translate-x-1/2 items-center gap-3 whitespace-nowrap rounded-md border bg-background px-3 py-2 text-xs shadow-lg">
                    <span className="font-semibold">对比模式（只读）</span>
                    <span className="text-green-600">绿色：只在数据库中</span>
                    <span className="text-red-600">红色：只在模型中</span>
                    <span className="text-yellow-600">
                        黄色：定义不同（显示数据库中的值）
                    </span>
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7"
                        onClick={() => openCompareDatabaseDialog()}
                    >
                        返回差异清单
                    </Button>
                    <Button
                        type="button"
                        size="sm"
                        className="h-7"
                        onClick={exitHighlight}
                    >
                        退出对比
                    </Button>
                </div>
            ) : null}
        </>
    );
};
