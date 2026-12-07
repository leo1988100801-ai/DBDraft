import React, { useCallback, useEffect, useMemo } from 'react';
import {
    CircleDotDashed,
    GripVertical,
    Pencil,
    EllipsisVertical,
    Trash2,
    FileType2,
    FileKey2,
    Check,
    Group,
    Copy,
    Maximize2,
    Sparkles,
} from 'lucide-react';
import {
    aiTableActions,
    tablesTarget,
    useAiEntryAvailable,
} from '@/pages/editor-page/ai-panel/ai-entry';
import { ListItemHeaderButton } from '@/pages/editor-page/side-panel/list-item-header-button/list-item-header-button';
import type { DBTable } from '@/lib/domain/db-table';
import { Input } from '@/components/input/input';
import { useChartDB } from '@/hooks/use-chartdb';
import { useClickAway, useKeyPressEvent } from 'react-use';
import { useSortable } from '@dnd-kit/sortable';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from '@/components/dropdown-menu/dropdown-menu';
import {
    requestGroupName,
    useGroupText,
    useTableGroups,
} from '../../../table-groups/use-table-groups';
import { useFocusOn } from '@/hooks/use-focus-on';
import { useTranslation } from 'react-i18next';
import { useDialog } from '@/hooks/use-dialog';
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from '@/components/tooltip/tooltip';
import { cloneTable } from '@/lib/clone';
import type { DBSchema } from '@/lib/domain';
import { defaultSchemas } from '@/lib/data/default-schemas';
import { useDiagramFilter } from '@/context/diagram-filter-context/use-diagram-filter';

export interface TableListItemHeaderProps {
    table: DBTable;
}

export const TableListItemHeader: React.FC<TableListItemHeaderProps> = ({
    table,
}) => {
    const {
        updateTable,
        updateTablesState,
        removeTable,
        createIndex,
        createField,
        createTable,
        schemas,
        databaseType,
        readonly,
    } = useChartDB();
    const { schemasDisplayed } = useDiagramFilter();
    const { openTableSchemaDialog, openTableEditorDialog } = useDialog();
    const { t, i18n } = useTranslation();
    const editInDialogLabel = i18n.resolvedLanguage?.startsWith('zh')
        ? '放大编辑'
        : 'Edit in large view';
    const { focusOnTable } = useFocusOn();
    const aiAvailable = useAiEntryAvailable();
    const [editMode, setEditMode] = React.useState(false);
    const [tableName, setTableName] = React.useState(table.name);
    const inputRef = React.useRef<HTMLInputElement>(null);
    const { listeners } = useSortable({ id: table.id });
    const groupText = useGroupText();
    const { groups, moveTablesToGroup } = useTableGroups();

    const moveToNewGroup = useCallback(async () => {
        const name = await requestGroupName(groupText.newGroupTitle);
        if (name) moveTablesToGroup([table.id], name);
    }, [groupText.newGroupTitle, moveTablesToGroup, table.id]);

    const editTableName = useCallback(() => {
        if (!editMode) return;
        if (tableName.trim()) {
            updateTable(table.id, { name: tableName.trim() });
        }

        setEditMode(false);
    }, [tableName, table.id, updateTable, editMode]);

    const abortEdit = useCallback(() => {
        setEditMode(false);
        setTableName(table.name);
    }, [table.name]);

    useClickAway(inputRef, editTableName);
    useKeyPressEvent('Enter', editTableName);
    useKeyPressEvent('Escape', abortEdit);

    const enterEditMode = (e: React.MouseEvent) => {
        e.stopPropagation();
        setEditMode(true);
    };

    const handleFocusOnTable = useCallback(
        (event: React.MouseEvent<HTMLButtonElement, MouseEvent>) => {
            event.stopPropagation();
            focusOnTable(table.id);
        },
        [focusOnTable, table.id]
    );

    const deleteTableHandler = useCallback(() => {
        removeTable(table.id);
    }, [table.id, removeTable]);

    const updateTableSchema = useCallback(
        ({ schema }: { schema: DBSchema }) => {
            updateTablesState((currentTables) =>
                currentTables.map((t) =>
                    t.id === table.id || !t.schema
                        ? { ...t, schema: schema.name }
                        : t
                )
            );
        },
        [table.id, updateTablesState]
    );

    const changeSchema = useCallback(() => {
        openTableSchemaDialog({
            table,
            schemas,
            onConfirm: updateTableSchema,
            allowSchemaCreation: true,
        });
    }, [openTableSchemaDialog, table, schemas, updateTableSchema]);

    const duplicateTableHandler = useCallback(
        (e: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
            e.stopPropagation();
            const clonedTable = cloneTable(table);

            clonedTable.name = `${clonedTable.name}_copy`;
            clonedTable.x += 30;
            clonedTable.y += 50;

            createTable(clonedTable);
        },
        [createTable, table]
    );

    const renderDropDownMenu = useCallback(
        () => (
            <DropdownMenu>
                <DropdownMenuTrigger>
                    <ListItemHeaderButton>
                        <EllipsisVertical />
                    </ListItemHeaderButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="w-fit min-w-40">
                    <DropdownMenuLabel>
                        {t(
                            'side_panel.tables_section.table.table_actions.title'
                        )}
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuGroup>
                        <DropdownMenuItem
                            className="flex justify-between gap-4"
                            onClick={(e) => {
                                e.stopPropagation();
                                openTableEditorDialog({ tableId: table.id });
                            }}
                        >
                            {editInDialogLabel}
                            <Maximize2 className="size-3.5" />
                        </DropdownMenuItem>
                        {aiAvailable ? (
                            <DropdownMenuSub>
                                <DropdownMenuSubTrigger
                                    className="flex items-center gap-4"
                                    onClick={(e) => e.stopPropagation()}
                                >
                                    AI 助手
                                    <Sparkles className="ml-auto size-3.5" />
                                </DropdownMenuSubTrigger>
                                <DropdownMenuSubContent className="min-w-32">
                                    {aiTableActions(tablesTarget([table])).map(
                                        (action) => (
                                            <DropdownMenuItem
                                                key={action.id}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    action.run();
                                                }}
                                            >
                                                {action.label}
                                            </DropdownMenuItem>
                                        )
                                    )}
                                </DropdownMenuSubContent>
                            </DropdownMenuSub>
                        ) : null}
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                    {schemas.length > 0 || defaultSchemas?.[databaseType] ? (
                        <>
                            <DropdownMenuGroup>
                                <DropdownMenuItem
                                    className="flex justify-between gap-4"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        changeSchema();
                                    }}
                                >
                                    {t(
                                        'side_panel.tables_section.table.table_actions.change_schema'
                                    )}
                                    <Group className="size-3.5" />
                                </DropdownMenuItem>
                            </DropdownMenuGroup>
                            <DropdownMenuSeparator />
                        </>
                    ) : null}
                    <DropdownMenuGroup>
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger
                                onClick={(e) => e.stopPropagation()}
                            >
                                {groupText.moveTo}
                            </DropdownMenuSubTrigger>
                            <DropdownMenuSubContent className="min-w-36">
                                {groups.map((group) => (
                                    <DropdownMenuItem
                                        key={group}
                                        className="flex justify-between gap-4"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            moveTablesToGroup(
                                                [table.id],
                                                group
                                            );
                                        }}
                                    >
                                        {group}
                                        {table.group === group ? (
                                            <Check className="size-3.5" />
                                        ) : null}
                                    </DropdownMenuItem>
                                ))}
                                {groups.length ? (
                                    <DropdownMenuSeparator />
                                ) : null}
                                <DropdownMenuItem
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        moveToNewGroup();
                                    }}
                                >
                                    {groupText.newGroup}
                                </DropdownMenuItem>
                                {table.group ? (
                                    <DropdownMenuItem
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            moveTablesToGroup([table.id], null);
                                        }}
                                    >
                                        {groupText.removeFromGroup}
                                    </DropdownMenuItem>
                                ) : null}
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                    <DropdownMenuGroup>
                        <DropdownMenuItem
                            className="flex justify-between gap-4"
                            onClick={(e) => {
                                e.stopPropagation();
                                createField(table.id);
                            }}
                        >
                            {t(
                                'side_panel.tables_section.table.table_actions.add_field'
                            )}
                            <FileType2 className="size-3.5" />
                        </DropdownMenuItem>
                        {!table.isView ? (
                            <DropdownMenuItem
                                className="flex justify-between gap-4"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    createIndex(table.id);
                                }}
                            >
                                {t(
                                    'side_panel.tables_section.table.table_actions.add_index'
                                )}
                                <FileKey2 className="size-3.5" />
                            </DropdownMenuItem>
                        ) : null}
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                    <DropdownMenuGroup>
                        <DropdownMenuItem
                            onClick={duplicateTableHandler}
                            className="flex justify-between"
                        >
                            {t(
                                'side_panel.tables_section.table.table_actions.duplicate_table'
                            )}
                            <Copy className="size-3.5" />
                        </DropdownMenuItem>
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                    <DropdownMenuGroup>
                        <DropdownMenuItem
                            onClick={deleteTableHandler}
                            className="flex justify-between !text-red-700"
                        >
                            {t(
                                'side_panel.tables_section.table.table_actions.delete_table'
                            )}
                            <Trash2 className="size-3.5 text-red-700" />
                        </DropdownMenuItem>
                    </DropdownMenuGroup>
                </DropdownMenuContent>
            </DropdownMenu>
        ),
        [
            table,
            aiAvailable,
            createField,
            createIndex,
            deleteTableHandler,
            duplicateTableHandler,
            t,
            changeSchema,
            schemas.length,
            databaseType,
            groups,
            groupText,
            moveTablesToGroup,
            moveToNewGroup,
            openTableEditorDialog,
            editInDialogLabel,
        ]
    );

    const tableComment = useMemo(
        () => table.comments?.replace(/\s+/g, ' ').trim() ?? '',
        [table.comments]
    );

    const schemaToDisplay = useMemo(() => {
        if (schemasDisplayed.length > 1) {
            return table.schema ?? defaultSchemas[databaseType];
        }
    }, [table.schema, schemasDisplayed.length, databaseType]);

    useEffect(() => {
        if (table.name.trim()) {
            setTableName(table.name.trim());
        }
    }, [table.name]);

    return (
        <div className="group flex h-11 flex-1 items-center justify-between gap-1 overflow-hidden">
            {!readonly ? (
                <div
                    className="flex cursor-move items-center justify-center"
                    {...listeners}
                >
                    <GripVertical className="size-4 text-muted-foreground" />
                </div>
            ) : null}
            <div className="flex min-w-0 flex-1 flex-col justify-center px-1">
                {editMode ? (
                    <Input
                        ref={inputRef}
                        autoFocus
                        type="text"
                        placeholder={table.name}
                        value={tableName}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setTableName(e.target.value)}
                        className="h-7 w-full focus-visible:ring-0"
                    />
                ) : !readonly ? (
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <div
                                onDoubleClick={enterEditMode}
                                className="text-editable truncate px-2 py-0.5"
                            >
                                {table.name}
                                <span className="text-xs text-muted-foreground">
                                    {schemaToDisplay
                                        ? ` (${schemaToDisplay})`
                                        : ''}
                                </span>
                            </div>
                        </TooltipTrigger>
                        <TooltipContent>
                            {t('tool_tips.double_click_to_edit')}
                        </TooltipContent>
                    </Tooltip>
                ) : (
                    <div className="truncate px-2 py-0.5">
                        {table.name}
                        <span className="text-xs text-muted-foreground">
                            {schemaToDisplay ? ` (${schemaToDisplay})` : ''}
                        </span>
                    </div>
                )}
                {!editMode && tableComment ? (
                    <div
                        className="truncate px-2 text-xs font-normal leading-4 text-muted-foreground"
                        title={table.comments ?? undefined}
                    >
                        {tableComment}
                    </div>
                ) : null}
            </div>
            <div className="flex flex-row-reverse items-center">
                {!editMode ? (
                    <>
                        {!readonly ? <div>{renderDropDownMenu()}</div> : null}
                        {!readonly ? (
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <ListItemHeaderButton
                                        aria-label={editInDialogLabel}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            openTableEditorDialog({
                                                tableId: table.id,
                                            });
                                        }}
                                    >
                                        <Maximize2 />
                                    </ListItemHeaderButton>
                                </TooltipTrigger>
                                <TooltipContent>
                                    {editInDialogLabel}
                                </TooltipContent>
                            </Tooltip>
                        ) : null}
                        {table.isMaterializedView ? (
                            <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0 text-[10px] font-medium text-primary">
                                物化视图
                            </span>
                        ) : table.isView ? (
                            <span className="shrink-0 rounded bg-muted px-1.5 py-0 text-[10px] font-medium text-muted-foreground">
                                视图
                            </span>
                        ) : null}
                        <div className="flex flex-row-reverse md:hidden md:group-hover:flex">
                            {!readonly ? (
                                <ListItemHeaderButton onClick={enterEditMode}>
                                    <Pencil />
                                </ListItemHeaderButton>
                            ) : null}
                            <ListItemHeaderButton onClick={handleFocusOnTable}>
                                <CircleDotDashed />
                            </ListItemHeaderButton>
                        </div>
                    </>
                ) : (
                    <ListItemHeaderButton onClick={editTableName}>
                        <Check />
                    </ListItemHeaderButton>
                )}
            </div>
        </div>
    );
};
