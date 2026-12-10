import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Play, Square, SquareTerminal, Table2 } from 'lucide-react';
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
import { ResultPanel } from '../result/result-panel';

export interface TableDataTabProps {
    tab: QueryTab;
}

/** 表数据标签：只读浏览一张表，可写 WHERE 和 ORDER BY 重新查询。 */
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

    const query = useCallback(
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

    // 从对象树打开时读一次；重新打开项目恢复的标签等用户点“查询”。
    const autoRun = useRef(takeAutoRun(tab.id));
    useEffect(() => {
        if (autoRun.current && profile) {
            autoRun.current = false;
            query();
        }
    }, [profile, query]);

    const columns =
        run?.result?.results[run.result.results.length - 1]?.columns ?? [];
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
                        <span className="text-muted-foreground">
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
                <span
                    className="shrink-0 rounded border px-1 py-0.5 text-[10px] text-muted-foreground"
                    title="表数据标签只能浏览，执行时按只读连接处理"
                >
                    只读浏览
                </span>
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
                />
            </div>
        </div>
    );
};
