import React, { useCallback, useEffect, useMemo } from 'react';
import { TableList } from './table-list/table-list';
import { Button } from '@/components/button/button';
import { Table, View, X, EyeOff, FolderTree, Sparkles } from 'lucide-react';
import {
    askAiCreateTable,
    useAiEntryAvailable,
} from '@/pages/editor-page/ai-panel/ai-entry';
import { Input } from '@/components/input/input';
import type { DBTable } from '@/lib/domain/db-table';
import { useChartDB } from '@/hooks/use-chartdb';
import { EmptyState } from '@/components/empty-state/empty-state';
import { ScrollArea } from '@/components/scroll-area/scroll-area';
import { useTranslation } from 'react-i18next';
import { useDiagramFilter } from '@/context/diagram-filter-context/use-diagram-filter';
import { filterTable } from '@/lib/domain/diagram-filter/filter';
import { defaultSchemas } from '@/lib/data/default-schemas';
import { ButtonWithAlternatives } from '@/components/button/button-with-alternatives';
import { useLocalConfig } from '@/hooks/use-local-config';
import { TableGroupsMenu } from './table-groups/table-groups-menu';
import { GroupNamePrompt } from './table-groups/group-name-prompt';
import {
    setGroupView,
    useGroupText,
    useGroupView,
} from './table-groups/use-table-groups';
import { useCreateTable } from './use-create-table';
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from '@/components/tooltip/tooltip';

export interface TablesSectionProps {}

export const TablesSection: React.FC<TablesSectionProps> = () => {
    const { tables, databaseType, readonly } = useChartDB();
    const { filter, hasActiveFilter, resetFilter } = useDiagramFilter();
    const { t } = useTranslation();
    const [filterText, setFilterText] = React.useState('');
    const { showDBViews, setShowDBViews } = useLocalConfig();
    const groupView = useGroupView();
    const groupText = useGroupText();
    const filterInputRef = React.useRef<HTMLInputElement>(null);
    const aiAvailable = useAiEntryAvailable();

    // First, filter tables by the diagram filter (schemas/tables visibility)
    // This is computed once and reused for both filteredTables and allTablesHiddenByDiagramFilter
    const tablesFilteredByDiagram = useMemo(
        () =>
            tables.filter((table) =>
                filterTable({
                    table: { id: table.id, schema: table.schema },
                    filter,
                    options: { defaultSchema: defaultSchemas[databaseType] },
                })
            ),
        [tables, filter, databaseType]
    );

    // Check if all tables are hidden by the diagram filter (not the text search)
    const allTablesHiddenByDiagramFilter = useMemo(() => {
        if (!hasActiveFilter || tables.length === 0) {
            return false;
        }
        return tablesFilteredByDiagram.length === 0;
    }, [hasActiveFilter, tables.length, tablesFilteredByDiagram.length]);

    // Apply additional filters (text search and views) on top of diagram-filtered tables
    const filteredTables = useMemo(() => {
        const keyword = filterText.trim().toLowerCase();
        const filterTableName: (table: DBTable) => boolean = (table) =>
            !keyword ||
            table.name.toLowerCase().includes(keyword) ||
            !!table.comments?.toLowerCase().includes(keyword);

        const filterViews: (table: DBTable) => boolean = (table) =>
            showDBViews ? true : !table.isView;

        return tablesFilteredByDiagram
            .filter(filterTableName)
            .filter(filterViews);
    }, [tablesFilteredByDiagram, filterText, showDBViews]);

    const viewCounts = useMemo(() => {
        const views = tables.filter((table) => table.isView);
        const materialized = views.filter(
            (table) => table.isMaterializedView
        ).length;
        return {
            total: views.length,
            views: views.length - materialized,
            materialized,
        };
    }, [tables]);

    const createNewTable = useCreateTable();
    const handleCreateTable = useCallback(
        ({ view }: { view?: boolean }) => {
            setFilterText('');
            createNewTable({ view, group: groupView });
        },
        [createNewTable, groupView]
    );

    const handleClearFilter = useCallback(() => {
        setFilterText('');
    }, []);

    useEffect(() => {
        if (groupView !== null && !hasActiveFilter) setGroupView(null);
    }, [groupView, hasActiveFilter]);

    return (
        <section
            className="flex flex-1 flex-col overflow-hidden px-2"
            data-vaul-no-drag
        >
            <div className="flex items-center justify-between gap-2 py-1">
                <div className="flex-1">
                    <Input
                        ref={filterInputRef}
                        type="text"
                        placeholder={t('side_panel.tables_section.filter')}
                        className="h-8 w-full focus-visible:ring-0"
                        value={filterText}
                        onChange={(e) => setFilterText(e.target.value)}
                    />
                </div>
                {viewCounts.total > 0 ? (
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <Button
                                variant={showDBViews ? 'secondary' : 'ghost'}
                                className="h-8 gap-1 px-2 text-xs"
                                data-testid="toggle-db-views"
                                aria-pressed={showDBViews}
                                onClick={() => setShowDBViews(!showDBViews)}
                            >
                                {showDBViews ? (
                                    <View className="size-4" />
                                ) : (
                                    <EyeOff className="size-4" />
                                )}
                                {viewCounts.total}
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent>
                            {showDBViews ? '隐藏' : '显示'}视图（视图{' '}
                            {viewCounts.views} 个，物化视图{' '}
                            {viewCounts.materialized} 个）
                        </TooltipContent>
                    </Tooltip>
                ) : null}
                {!readonly ? (
                    <ButtonWithAlternatives
                        variant="secondary"
                        className="h-8 p-2 text-xs"
                        onClick={() => handleCreateTable({ view: false })}
                        dropdownTriggerClassName="px-1"
                        chevronDownIconClassName="!size-3.5"
                        alternatives={[
                            ...(showDBViews
                                ? [
                                      {
                                          label: t(
                                              'side_panel.tables_section.add_view'
                                          ),
                                          onClick: () =>
                                              handleCreateTable({ view: true }),
                                          icon: <View className="size-4" />,
                                          className: 'text-xs',
                                      },
                                  ]
                                : []),
                            ...(aiAvailable
                                ? [
                                      {
                                          label: '用 AI 建表',
                                          onClick: () =>
                                              askAiCreateTable(groupView),
                                          icon: <Sparkles className="size-4" />,
                                          className: 'text-xs',
                                      },
                                  ]
                                : []),
                        ]}
                    >
                        <Table className="h-4" />
                        {t('side_panel.tables_section.add_table')}
                    </ButtonWithAlternatives>
                ) : null}
                {!readonly && tables.length > 0 ? <TableGroupsMenu /> : null}
            </div>
            <GroupNamePrompt />
            {groupView !== null && hasActiveFilter ? (
                <div className="mb-2 flex items-center gap-2 rounded-md border border-primary/40 bg-primary/5 px-3 py-2">
                    <FolderTree className="size-4 shrink-0 text-primary" />
                    <span className="min-w-0 flex-1 truncate text-xs">
                        {groupText.viewingGroup(groupView)}
                    </span>
                    <Button
                        variant="outline"
                        size="sm"
                        className="h-6 px-2 text-xs"
                        onClick={() => resetFilter()}
                    >
                        {groupText.showAll}
                    </Button>
                </div>
            ) : null}
            {/* Indicator when all tables are hidden by diagram filter */}
            {allTablesHiddenByDiagramFilter && (
                <div className="mb-2 flex items-center gap-2 rounded-md border bg-muted/50 px-3 py-2">
                    <EyeOff className="size-4 text-muted-foreground" />
                    <span className="flex-1 text-xs text-muted-foreground">
                        {t('side_panel.tables_section.all_hidden')}
                    </span>
                    <Button
                        variant="outline"
                        size="sm"
                        className="h-6 px-2 text-xs"
                        onClick={() => resetFilter()}
                    >
                        {t('side_panel.tables_section.show_all')}
                    </Button>
                </div>
            )}
            <div className="flex flex-1 flex-col overflow-hidden">
                <ScrollArea className="h-full">
                    {tables.length === 0 ? (
                        <EmptyState
                            title={t(
                                'side_panel.tables_section.empty_state.title'
                            )}
                            description={t(
                                'side_panel.tables_section.empty_state.description'
                            )}
                            className="mt-20"
                            secondaryAction={
                                !readonly
                                    ? {
                                          label: t(
                                              'side_panel.tables_section.add_table'
                                          ),
                                          onClick: () =>
                                              handleCreateTable({
                                                  view: false,
                                              }),
                                      }
                                    : undefined
                            }
                        />
                    ) : filterText && filteredTables.length === 0 ? (
                        <div className="mt-10 flex flex-col items-center gap-2">
                            <div className="text-sm text-muted-foreground">
                                {t('side_panel.tables_section.no_results')}
                            </div>
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={handleClearFilter}
                                className="gap-1"
                            >
                                <X className="size-3.5" />
                                {t('side_panel.tables_section.clear')}
                            </Button>
                        </div>
                    ) : (
                        <TableList
                            tables={filteredTables}
                            filtering={!!filterText.trim()}
                        />
                    )}
                </ScrollArea>
            </div>
        </section>
    );
};
