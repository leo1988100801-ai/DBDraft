import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
    Check,
    Play,
    Square,
    SquareTerminal,
    Table2,
    Undo2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/button/button';
import { Input } from '@/components/input/input';
import { useChartDB } from '@/hooks/use-chartdb';
import { useConnectionProfiles } from '@/lib/desktop/connection-profiles';
import { toProjectConnection } from '@/lib/desktop/project/project-file';
import {
    connectionEnvLabel,
    connectionEnvStyle,
} from '@/lib/desktop/connection-env';
import {
    openTab,
    takeAutoRun,
    updateTab,
    type QueryTab,
} from '@/lib/desktop/query/query-tabs-store';
import {
    cancelRun,
    getRun,
    runQuery,
    useQueryRun,
} from '@/lib/desktop/query/query-run-store';
import { queryConnection } from '@/lib/desktop/query/query-connection';
import { withPassword } from '@/lib/desktop/password-prompt';
import { qualifiedName } from '@/lib/desktop/query/sql-ident';
import {
    browseSql,
    checkBrowseSql,
    orderClause,
    parseOrder,
} from '@/lib/desktop/query/table-browse';
import {
    addInsertRow,
    buildTableChanges,
    confirmDiscardEdits,
    deleteEditRows,
    discardTableEdits,
    displayRows,
    editCounts,
    isDefaultCell,
    isEditedCell,
    parseEditText,
    restoreEditRows,
    rowEditState,
    setCellEdit,
    useTableEdits,
} from '@/lib/desktop/query/table-edit-store';
import {
    desktopBridge,
    type TableEditChanges,
    type TableEditInfo,
} from '@/lib/desktop/desktop-bridge';
import { cleanIpcError } from '@/lib/desktop/connection-profiles';
import { ResultPanel } from '../result/result-panel';
import type { GridEditing } from '../result/result-grid';
import { TableEditConfirm } from './table-edit-confirm';

export interface TableDataTabProps {
    tab: QueryTab;
}

/** 表数据标签：浏览一张表，可写 WHERE 和 ORDER BY 重新查询；有主键或唯一键的表可以编辑后提交。 */
export const TableDataTab: React.FC<TableDataTabProps> = ({ tab }) => {
    const { databaseType } = useChartDB();
    const profiles = useConnectionProfiles(databaseType);
    const profile = profiles.find((p) => p.id === tab.connectionId);
    const saved = profile ? toProjectConnection(profile) : undefined;
    const run = useQueryRun(tab.id);
    const running = run?.status === 'running';
    const [where, setWhere] = useState(tab.where ?? '');
    const [orderBy, setOrderBy] = useState(tab.orderBy ?? '');
    const [problem, setProblem] = useState<string>();
    const table = tab.table;

    const sqlFor = useCallback(
        (w: string, o: string) =>
            table
                ? browseSql(databaseType, table, profile?.database, w, o)
                : '',
        [databaseType, table, profile?.database]
    );

    const runBrowse = useCallback(
        (w = where, o = orderBy) => {
            if (!profile || !table) return;
            const sql = sqlFor(w, o);
            const error = checkBrowseSql(databaseType, sql);
            setProblem(error);
            if (error) return;
            updateTab(tab.id, { where: w, orderBy: o });
            void withPassword(databaseType, profile, async () => {
                await runQuery({
                    tabId: tab.id,
                    databaseType,
                    // 浏览数据一律按只读执行，条件里写了修改语句也会被拦下。
                    connection: {
                        ...queryConnection(databaseType, profile, tab.database),
                        readOnly: true,
                    },
                    sql,
                    scope: 'all',
                    offset: 0,
                });
                return getRun(tab.id)?.error;
            });
        },
        [
            where,
            orderBy,
            profile,
            table,
            sqlFor,
            databaseType,
            tab.id,
            tab.database,
        ]
    );

    /** 重新查询；有没提交的修改时先问是否放弃。 */
    const query = (w = where, o = orderBy) =>
        void confirmDiscardEdits([tab.id], '重新查询').then(
            (ok) => ok && runBrowse(w, o)
        );

    // 从对象树打开时读一次；重新打开项目恢复的标签等用户点“查询”。
    const autoRun = useRef(takeAutoRun(tab.id));
    useEffect(() => {
        if (autoRun.current && profile) {
            autoRun.current = false;
            runBrowse();
        }
    }, [profile, runBrowse]);

    const last = run?.result?.results[run.result.results.length - 1];
    const columns = last?.columns ?? [];
    const baseRows = last?.rows ?? [];
    const queryId = run?.result?.queryId;

    // 修改按结果的行号记录，换了一次查询结果就作废。
    const editedQuery = useRef(queryId);
    useEffect(() => {
        if (editedQuery.current === queryId) return;
        editedQuery.current = queryId;
        discardTableEdits(tab.id);
    }, [queryId, tab.id]);

    const edits = useTableEdits(tab.id);
    const connection = profile
        ? queryConnection(databaseType, profile, tab.database)
        : undefined;
    const [info, setInfo] = useState<TableEditInfo>();
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [changes, setChanges] = useState<TableEditChanges>();
    const [notice, setNotice] = useState<string>();
    const infoKey =
        profile && table && last?.columns
            ? JSON.stringify([
                  databaseType,
                  profile.id,
                  tab.database,
                  table,
                  connection?.readOnly,
              ])
            : '';
    const loadedInfo = useRef('');
    useEffect(() => {
        if (!infoKey || loadedInfo.current === infoKey || !connection) return;
        loadedInfo.current = infoKey;
        setInfo(undefined);
        const bridge = desktopBridge?.tableEdit;
        if (!bridge || !table) {
            setInfo({ editable: false, reason: '只有桌面版可以编辑表数据' });
            return;
        }
        bridge
            .info({ databaseType, connection, table })
            .then(setInfo)
            .catch((error) => {
                loadedInfo.current = '';
                setInfo({
                    editable: false,
                    reason: `读不到表的键：${cleanIpcError(error)}`,
                });
            });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [infoKey]);

    const missingKey =
        !!info?.editable &&
        !!info.key?.some((k) => !columns.some((c) => c.name === k));
    const editReason = !info
        ? undefined
        : !info.editable
          ? info.reason
          : missingKey
            ? '查询结果里缺少键列，不能编辑'
            : undefined;
    const editable = !!info?.editable && !missingKey && !!last?.columns;
    const infoColumns = new Map(info?.columns?.map((c) => [c.name, c]));
    const counts = editCounts(edits);
    const pending = counts.updates + counts.inserts + counts.deletes;
    const summary = [
        counts.updates ? `修改 ${counts.updates} 行` : '',
        counts.inserts ? `新增 ${counts.inserts} 行` : '',
        counts.deletes ? `删除 ${counts.deletes} 行` : '',
    ]
        .filter(Boolean)
        .join('、');

    const gridEdit: GridEditing | undefined = editable
        ? {
              disabled: confirmOpen,
              columnReadOnly: (col) => {
                  const column = columns[col];
                  const known = column && infoColumns.get(column.name);
                  if (!known) return '不是表里的列';
                  if (known.readOnly) return known.readOnly;
                  return column.kind === 'array' || column.kind === 'binary'
                      ? '这种类型不支持在表格里编辑'
                      : undefined;
              },
              rowState: (row) => rowEditState(edits, baseRows.length, row),
              cellState: (row, col) => {
                  const name = columns[col]?.name ?? '';
                  return isDefaultCell(edits, baseRows.length, row, name)
                      ? 'default'
                      : isEditedCell(edits, baseRows.length, row, name)
                        ? 'edited'
                        : undefined;
              },
              setCell: (row, col, value) => {
                  let next: string | null = null;
                  if (value !== null) {
                      const parsed = parseEditText(columns[col]?.kind, value);
                      if ('error' in parsed) return parsed.error;
                      next = parsed.value;
                  }
                  setNotice(undefined);
                  setCellEdit(tab.id, baseRows, columns, row, col, next);
                  return undefined;
              },
              addRow: () => {
                  setNotice(undefined);
                  addInsertRow(tab.id);
              },
              deleteRows: (rows) =>
                  deleteEditRows(tab.id, baseRows.length, rows),
              restoreRows: (rows) => restoreEditRows(tab.id, rows),
          }
        : undefined;

    const openConfirm = () => {
        if (!info?.key || !pending) return;
        setChanges(buildTableChanges(edits, columns, baseRows, info.key));
        setConfirmOpen(true);
    };

    const order = parseOrder(
        databaseType,
        tab.orderBy,
        columns.map((c) => c.name)
    );

    const onKey = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            query();
        }
    };

    if (!table) return null;
    const name = qualifiedName(databaseType, table, profile?.database);

    return (
        <div className="flex h-full min-h-0 flex-col">
            <div
                data-env={saved?.env}
                className={cn(
                    'flex h-9 shrink-0 items-center gap-1.5 border-b px-2 text-xs',
                    saved && saved.env !== 'dev' && 'border-b-2',
                    saved && connectionEnvStyle[saved.env].border
                )}
            >
                <Table2 className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="max-w-56 truncate font-medium" title={name}>
                    {name}
                </span>
                {saved ? (
                    <>
                        <span className="shrink-0 whitespace-nowrap text-muted-foreground">
                            {saved.name}
                        </span>
                        <span
                            className={cn(
                                'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium',
                                connectionEnvStyle[saved.env].badge
                            )}
                        >
                            {connectionEnvLabel[saved.env]}
                        </span>
                    </>
                ) : (
                    <span className="text-red-600">连接已删除</span>
                )}
                {editable ? (
                    <span
                        className="shrink-0 rounded border border-emerald-300 px-1 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300"
                        title={`双击单元格或按 F2 编辑，按键（${info?.key?.join('、')}）定位行；提交前可以放弃`}
                        data-testid="table-edit-state"
                        data-editable="true"
                    >
                        可编辑
                    </span>
                ) : (
                    <span
                        className="max-w-72 shrink-0 truncate rounded border px-1 py-0.5 text-[10px] text-muted-foreground"
                        title={
                            editReason
                                ? `不能编辑：${editReason}`
                                : '查询后检查能否编辑'
                        }
                        data-testid="table-edit-state"
                        data-editable="false"
                    >
                        {editReason ? `只读：${editReason}` : '只读浏览'}
                    </span>
                )}
                {pending ? (
                    <>
                        <span
                            className="shrink-0 text-amber-700 dark:text-amber-300"
                            data-testid="table-edit-summary"
                        >
                            {summary}
                        </span>
                        <Button
                            className="h-7 gap-1 px-2 text-xs"
                            disabled={confirmOpen || running}
                            onClick={openConfirm}
                            data-testid="table-edit-submit"
                        >
                            <Check className="size-3.5" />
                            提交
                        </Button>
                        <Button
                            variant="ghost"
                            className="h-7 gap-1 px-2 text-xs"
                            disabled={confirmOpen}
                            onClick={() => {
                                discardTableEdits(tab.id);
                                setNotice(undefined);
                            }}
                            data-testid="table-edit-discard"
                        >
                            <Undo2 className="size-3.5" />
                            放弃修改
                        </Button>
                    </>
                ) : null}
                <div className="mx-1 h-4 w-px bg-border" />
                <span className="shrink-0 font-mono text-muted-foreground">
                    WHERE
                </span>
                <Input
                    value={where}
                    aria-label="筛选条件"
                    placeholder="例如 status = 1"
                    className="h-7 min-w-24 flex-1 font-mono text-xs"
                    onChange={(e) => setWhere(e.target.value)}
                    onKeyDown={onKey}
                />
                <span className="shrink-0 font-mono text-muted-foreground">
                    ORDER BY
                </span>
                <Input
                    value={orderBy}
                    aria-label="排序"
                    placeholder="例如 id DESC"
                    className="h-7 w-40 font-mono text-xs"
                    onChange={(e) => setOrderBy(e.target.value)}
                    onKeyDown={onKey}
                />
                <Button
                    variant="ghost"
                    className="h-7 gap-1 px-2 text-xs"
                    disabled={!profile || running}
                    title="按条件重新查询（Enter）"
                    onClick={() => query()}
                >
                    <Play className="size-3.5 text-emerald-600" />
                    查询
                </Button>
                <Button
                    variant="ghost"
                    className="h-7 gap-1 px-2 text-xs"
                    disabled={!running || run?.cancelling}
                    onClick={() => cancelRun(tab.id)}
                >
                    <Square className="size-3.5 text-red-600" />
                    取消
                </Button>
                <Button
                    variant="ghost"
                    className="h-7 px-2"
                    title="把这条查询复制到新的查询标签里继续编辑"
                    aria-label="在查询标签中打开"
                    onClick={() =>
                        openTab({
                            connectionId: tab.connectionId,
                            database: tab.database,
                            sql: `${sqlFor(where, orderBy)};\n`,
                        })
                    }
                >
                    <SquareTerminal className="size-3.5" />
                </Button>
            </div>
            {problem ? (
                <div className="border-b px-2 py-1 text-xs text-red-600">
                    {problem}
                </div>
            ) : null}
            {notice ? (
                <div
                    className="border-b px-2 py-1 text-xs text-green-600"
                    data-testid="table-edit-notice"
                >
                    {notice}
                </div>
            ) : null}
            <div className="min-h-0 flex-1">
                <ResultPanel
                    tabId={tab.id}
                    run={run}
                    placeholder={
                        <div className="p-3 text-xs text-muted-foreground">
                            点击“查询”读取表数据。
                        </div>
                    }
                    serverSort={{
                        column: order?.column,
                        direction: order?.direction,
                        onChange: (column, direction) => {
                            const next = column
                                ? orderClause(databaseType, column, direction)
                                : '';
                            setOrderBy(next);
                            query(where, next);
                        },
                    }}
                    exportContext={{
                        databaseType,
                        connection: profile
                            ? {
                                  ...queryConnection(
                                      databaseType,
                                      profile,
                                      tab.database
                                  ),
                                  readOnly: true,
                              }
                            : undefined,
                        profile,
                        name: table.name,
                        table: name,
                    }}
                    edit={
                        gridEdit
                            ? {
                                  rows: displayRows(edits, columns, baseRows),
                                  grid: gridEdit,
                              }
                            : undefined
                    }
                />
            </div>
            {connection && changes && saved ? (
                <TableEditConfirm
                    open={confirmOpen}
                    onOpenChange={setConfirmOpen}
                    databaseType={databaseType}
                    connection={connection}
                    table={table}
                    changes={changes}
                    guard={{
                        env: saved.env,
                        readOnly: saved.readOnly,
                        name: saved.name,
                    }}
                    summary={summary}
                    onCommitted={() => {
                        setNotice(`已提交：${summary}，已重新读取表数据`);
                        discardTableEdits(tab.id);
                        runBrowse();
                    }}
                />
            ) : null}
        </div>
    );
};
