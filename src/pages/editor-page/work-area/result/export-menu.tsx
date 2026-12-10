import React, { useState } from 'react';
import { ChevronDown, Download } from 'lucide-react';
import { Button } from '@/components/button/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/components/dropdown-menu/dropdown-menu';
import { useToast } from '@/components/toast/use-toast';
import type { DatabaseType } from '@/lib/domain/database-type';
import type {
    DatabaseConnection,
    QueryCell,
    QueryColumn,
} from '@/lib/desktop/desktop-bridge';
import {
    getExportJob,
    startExport,
    useExportJob,
} from '@/lib/desktop/query/export-store';
import type { ConnectionProfile } from '@/lib/desktop/connection-profiles';
import { withPassword } from '@/lib/desktop/password-prompt';
import {
    defaultFileName,
    guessInsertTable,
} from '@/lib/desktop/query/export-options';
import { ExportDialog, type ExportMode } from './export-dialog';

/** 导出要用到的连接信息，由查询标签和表数据标签提供。 */
export interface ExportContext {
    databaseType: DatabaseType;
    /** 连接已删除时为空，只能导出当前结果 */
    connection?: DatabaseConnection;
    /** 整条查询导出前用来确认有密码 */
    profile?: ConnectionProfile;
    /** 默认文件名 */
    name: string;
    /** INSERT 语句默认的表名；不填时从语句里猜 */
    table?: string;
}

export interface ExportMenuProps {
    tabId: string;
    context: ExportContext;
    columns: QueryColumn[];
    statement: string;
    /** 结果网格里显示的行（按筛选和排序），点导出时才取 */
    getRows: () => QueryCell[][];
    rowCount: number;
    partial: boolean;
}

export const ExportMenu: React.FC<ExportMenuProps> = ({
    tabId,
    context,
    columns,
    statement,
    getRows,
    rowCount,
    partial,
}) => {
    const { toast } = useToast();
    const job = useExportJob(tabId);
    const [mode, setMode] = useState<ExportMode>();
    const [defaults, setDefaults] = useState({ name: '', table: '' });
    const running = job?.status === 'running';

    const openDialog = (next: ExportMode) => {
        setDefaults({
            name: defaultFileName(context.name),
            table: context.table ?? guessInsertTable(statement),
        });
        setMode(next);
    };

    const start: React.ComponentProps<typeof ExportDialog>['onStart'] = ({
        name,
        format,
        options,
    }) => {
        const exportMode = mode;
        setMode(undefined);
        const base = {
            tabId,
            name,
            format,
            options,
            databaseType: context.databaseType,
        };
        const request =
            exportMode === 'query' && context.connection
                ? {
                      ...base,
                      mode: 'query' as const,
                      connection: context.connection,
                      sql: statement,
                  }
                : {
                      ...base,
                      mode: 'result' as const,
                      columns,
                      rows: getRows(),
                  };
        const run = async () => {
            const previous = getExportJob(tabId)?.id;
            try {
                await startExport(request);
            } catch (error) {
                toast({
                    title: '无法导出',
                    description:
                        error instanceof Error ? error.message : String(error),
                    variant: 'destructive',
                });
            }
            const job = getExportJob(tabId);
            return job && job.id !== previous && job.status === 'error'
                ? job.error
                : undefined;
        };
        if (request.mode === 'query' && context.profile) {
            void withPassword(context.databaseType, context.profile, run);
        } else {
            void run();
        }
    };

    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button
                        variant="ghost"
                        className="h-6 gap-1 px-2 text-xs"
                        disabled={running}
                        title={
                            running
                                ? '正在导出，完成或取消后才能再导出'
                                : '导出到文件：CSV、Excel、JSON、Markdown、INSERT 语句'
                        }
                        data-testid="export-menu"
                    >
                        <Download className="size-3.5" />
                        导出
                        <ChevronDown className="size-3" />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="text-xs">
                    <DropdownMenuItem
                        className="text-xs"
                        data-testid="export-result"
                        onSelect={() => openDialog('result')}
                    >
                        导出显示的 {rowCount.toLocaleString('zh-CN')} 行…
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        className="text-xs"
                        data-testid="export-query"
                        disabled={!context.connection || !statement.trim()}
                        title="在单独的只读会话里重新执行这条语句，导出全部行"
                        onSelect={() => openDialog('query')}
                    >
                        整条查询导出（全部行）…
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            <ExportDialog
                open={!!mode}
                mode={mode ?? 'result'}
                rowCount={rowCount}
                partial={partial}
                hasBinary={columns.some((c) => c.kind === 'binary')}
                statement={statement}
                defaultName={defaults.name}
                defaultTable={defaults.table}
                onOpenChange={(open) => {
                    if (!open) setMode(undefined);
                }}
                onStart={start}
            />
        </>
    );
};
