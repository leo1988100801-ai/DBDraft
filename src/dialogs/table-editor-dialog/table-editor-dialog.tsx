import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize2, Minimize2, Plus, Sparkles } from 'lucide-react';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/components/dropdown-menu/dropdown-menu';
import {
    aiTableActions,
    tablesTarget,
    useAiEntryAvailable,
} from '@/pages/editor-page/ai-panel/ai-entry';
import {
    closestCenter,
    DndContext,
    type DragEndEvent,
    PointerSensor,
    useSensor,
    useSensors,
} from '@dnd-kit/core';
import {
    arrayMove,
    SortableContext,
    verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/dialog/dialog';
import { Button } from '@/components/button/button';
import { ColorPicker } from '@/components/color-picker/color-picker';
import {
    Tabs,
    TabsContent,
    TabsList,
    TabsTrigger,
} from '@/components/tabs/tabs';
import { useChartDB } from '@/hooks/use-chartdb';
import { useDialog } from '@/hooks/use-dialog';
import { cn, getOperatingSystem } from '@/lib/utils';
import type { DBField } from '@/lib/domain/db-field';
import { databaseIndexTypes, type DBIndex } from '@/lib/domain/db-index';
import type { DBCheckConstraint } from '@/lib/domain/db-check-constraint';
import { TableCheckConstraint } from '@/pages/editor-page/side-panel/tables-section/table-list/table-list-item/table-list-item-content/table-check-constraint/table-check-constraint';
import type { BaseDialogProps } from '../common/base-dialog-props';
import { CommitInput } from './commit-input';
import { EditorFieldRow, fieldGridColumns } from './editor-field-row';
import { EditorIndexRow } from './editor-index-row';
import { indexGridColumns } from './index-grid';
import { TableGroupSelect } from './table-group-select';

const undoKey = getOperatingSystem() === 'mac' ? '⌘Z' : 'Ctrl+Z';

const labels = {
    zh: {
        title: '编辑表结构',
        description: `修改会立即保存到图表，可以用 ${undoKey} 撤销。`,
        maximize: '最大化',
        restore: '还原',
        tableName: '表名',
        tableGroup: '分组',
        tableComment: '表注释',
        noComment: '没有注释',
        fields: '字段',
        indexes: '索引',
        checks: '检查约束',
        addField: '添加字段',
        addIndex: '添加索引',
        addCheck: '添加检查约束',
        columns: [
            '',
            '字段名',
            '类型',
            '长度',
            '精度',
            '非空',
            '主键',
            '唯一',
            '自增',
            '默认值',
            '注释',
            '',
        ],
        row: {
            fieldName: '字段名',
            fieldType: '类型',
            noTypes: '没有匹配的类型',
            lengthPlaceholder: '长度',
            scalePlaceholder: '小数位',
            defaultPlaceholder: '无',
            commentPlaceholder: '',
            deleteField: '删除字段',
        },
        indexColumns: {
            name: '索引名',
            fields: '字段',
            type: '类型',
            unique: '唯一',
            comment: '备注',
        },
        indexRow: {
            indexName: '索引名',
            selectFields: '选择字段',
            noFields: '没有匹配的字段',
            primaryKey: '主键',
            commentPlaceholder: '',
            deleteIndex: '删除索引',
        },
        emptyIndexes: '还没有索引。',
        emptyChecks: '还没有检查约束。',
    },
    en: {
        title: 'Edit table',
        description: `Changes are saved to the diagram immediately; use ${undoKey} to undo.`,
        maximize: 'Maximize',
        restore: 'Restore',
        tableName: 'Table name',
        tableGroup: 'Group',
        tableComment: 'Table comment',
        noComment: 'No comment',
        fields: 'Fields',
        indexes: 'Indexes',
        checks: 'Check constraints',
        addField: 'Add field',
        addIndex: 'Add index',
        addCheck: 'Add check',
        columns: [
            '',
            'Name',
            'Type',
            'Length',
            'Scale',
            'Not null',
            'PK',
            'Unique',
            'Auto inc',
            'Default',
            'Comment',
            '',
        ],
        row: {
            fieldName: 'Name',
            fieldType: 'Type',
            noTypes: 'No types found',
            lengthPlaceholder: 'Length',
            scalePlaceholder: 'Scale',
            defaultPlaceholder: 'None',
            commentPlaceholder: '',
            deleteField: 'Delete field',
        },
        indexColumns: {
            name: 'Name',
            fields: 'Fields',
            type: 'Type',
            unique: 'Unique',
            comment: 'Comment',
        },
        indexRow: {
            indexName: 'Name',
            selectFields: 'Select fields',
            noFields: 'No fields found',
            primaryKey: 'Primary key',
            commentPlaceholder: '',
            deleteIndex: 'Delete index',
        },
        emptyIndexes: 'No indexes yet.',
        emptyChecks: 'No check constraints yet.',
    },
};

type EditorTab = 'fields' | 'indexes' | 'checks';

export interface TableEditorDialogProps extends BaseDialogProps {
    tableId: string | null;
}

export const TableEditorDialog: React.FC<TableEditorDialogProps> = ({
    dialog,
    tableId,
}) => {
    const { i18n } = useTranslation();
    const text = i18n.resolvedLanguage?.startsWith('zh')
        ? labels.zh
        : labels.en;
    const { closeTableEditorDialog } = useDialog();
    const {
        tables,
        databaseType,
        readonly,
        updateTable,
        updateField,
        removeField,
        createField,
        createIndex,
        updateIndex,
        removeIndex,
        createCheckConstraint,
        updateCheckConstraint,
        removeCheckConstraint,
    } = useChartDB();
    const aiAvailable = useAiEntryAvailable();
    const [maximized, setMaximized] = useState(false);
    const [tab, setTab] = useState<EditorTab>('fields');
    const sensors = useSensors(useSensor(PointerSensor));

    const table = useMemo(
        () => tables.find((t) => t.id === tableId),
        [tables, tableId]
    );

    useEffect(() => {
        if (dialog.open) setTab('fields');
    }, [dialog.open, tableId]);

    useEffect(() => {
        if (dialog.open && tableId && !table) closeTableEditorDialog();
    }, [dialog.open, tableId, table, closeTableEditorDialog]);

    const handleFieldUpdate = useCallback(
        (fieldId: string, attrs: Partial<DBField>) => {
            if (!table) return;
            updateField(table.id, fieldId, attrs);
            if (attrs.primaryKey === false) {
                const remaining = table.fields.filter(
                    (f) => f.id !== fieldId && f.primaryKey
                );
                if (remaining.length === 1) {
                    updateField(
                        table.id,
                        remaining[0].id,
                        { unique: true },
                        { updateHistory: false }
                    );
                }
            }
        },
        [table, updateField]
    );

    const handleDragEnd = (event: DragEndEvent) => {
        const { active, over } = event;
        if (!table || !over || !active || active.id === over.id) return;
        const oldIndex = table.fields.findIndex((f) => f.id === active.id);
        const newIndex = table.fields.findIndex((f) => f.id === over.id);
        updateTable(table.id, {
            fields: arrayMove(table.fields, oldIndex, newIndex),
        });
    };

    const sortedIndexes = useMemo(
        () =>
            [...(table?.indexes ?? [])].sort(
                (a, b) => Number(!!b.isPrimaryKey) - Number(!!a.isPrimaryKey)
            ),
        [table?.indexes]
    );

    return (
        <Dialog
            {...dialog}
            onOpenChange={(open) => {
                if (!open) closeTableEditorDialog();
            }}
        >
            <DialogContent
                className={cn(
                    'flex max-w-none flex-col gap-3 overflow-hidden outline-none focus:outline-none focus-visible:ring-0',
                    maximized
                        ? 'h-screen w-screen sm:rounded-none'
                        : 'h-[86vh] w-[min(1320px,95vw)]'
                )}
                showClose
                onInteractOutside={(e) => e.preventDefault()}
                onEscapeKeyDown={(e) => {
                    // Inputs that use Escape to cancel their own edit.
                    if (
                        document.activeElement instanceof HTMLElement &&
                        document.activeElement.hasAttribute('data-local-escape')
                    ) {
                        e.preventDefault();
                    }
                }}
            >
                <Button
                    variant="ghost"
                    className="absolute right-10 top-[11px] size-7 p-0 text-muted-foreground"
                    title={maximized ? text.restore : text.maximize}
                    onClick={() => setMaximized((v) => !v)}
                >
                    {maximized ? (
                        <Minimize2 className="size-4" />
                    ) : (
                        <Maximize2 className="size-4" />
                    )}
                </Button>
                {aiAvailable && table && !readonly ? (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="ghost"
                                className="absolute right-[4.75rem] top-[11px] h-7 gap-1 px-2 text-xs text-muted-foreground"
                                title="让 AI 处理这张表"
                            >
                                <Sparkles className="size-3.5" />
                                AI
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="min-w-32">
                            {aiTableActions(tablesTarget([table])).map(
                                (action) => (
                                    <DropdownMenuItem
                                        key={action.id}
                                        onClick={() => {
                                            closeTableEditorDialog();
                                            action.run();
                                        }}
                                    >
                                        {action.label}
                                    </DropdownMenuItem>
                                )
                            )}
                        </DropdownMenuContent>
                    </DropdownMenu>
                ) : null}
                <DialogHeader
                    className="pr-28"
                    onDoubleClick={() => setMaximized((v) => !v)}
                >
                    <DialogTitle>
                        {text.title}
                        {table ? (
                            <span className="ml-2 font-normal text-muted-foreground">
                                {table.schema ? `${table.schema}.` : ''}
                                {table.name}
                            </span>
                        ) : null}
                    </DialogTitle>
                    <DialogDescription>{text.description}</DialogDescription>
                </DialogHeader>

                {table ? (
                    <>
                        <div className="grid grid-cols-[minmax(200px,1fr)_minmax(160px,0.7fr)_2fr_auto] items-start gap-3">
                            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                                {text.tableName}
                                <CommitInput
                                    className="h-8 text-sm text-foreground"
                                    value={table.name}
                                    readOnly={readonly}
                                    onCommit={(name) =>
                                        name.trim() &&
                                        updateTable(table.id, {
                                            name: name.trim(),
                                        })
                                    }
                                />
                            </label>
                            <div className="flex flex-col gap-1 text-xs text-muted-foreground">
                                {text.tableGroup}
                                <TableGroupSelect
                                    table={table}
                                    readonly={!!readonly}
                                />
                            </div>
                            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                                {text.tableComment}
                                <CommitInput
                                    multiline
                                    className="min-h-8 resize-y py-1.5 text-sm text-foreground"
                                    placeholder={text.noComment}
                                    value={table.comments ?? ''}
                                    readOnly={readonly}
                                    onCommit={(comments) =>
                                        updateTable(table.id, { comments })
                                    }
                                />
                            </label>
                            {!table.isView && !readonly ? (
                                <div className="pt-5">
                                    <ColorPicker
                                        color={table.color}
                                        onChange={(color) =>
                                            updateTable(table.id, { color })
                                        }
                                    />
                                </div>
                            ) : (
                                <div />
                            )}
                        </div>

                        <Tabs
                            value={tab}
                            onValueChange={(v) => setTab(v as EditorTab)}
                            className="flex min-h-0 flex-1 flex-col"
                        >
                            <div className="flex items-center justify-between gap-2">
                                <TabsList>
                                    <TabsTrigger value="fields">
                                        {text.fields} ({table.fields.length})
                                    </TabsTrigger>
                                    {!table.isView ? (
                                        <TabsTrigger value="indexes">
                                            {text.indexes} (
                                            {table.indexes.length})
                                        </TabsTrigger>
                                    ) : null}
                                    <TabsTrigger value="checks">
                                        {text.checks} (
                                        {table.checkConstraints?.length ?? 0})
                                    </TabsTrigger>
                                </TabsList>
                                {!readonly ? (
                                    <Button
                                        variant="outline"
                                        className="h-8 gap-1 px-3 text-xs"
                                        onClick={() => {
                                            if (tab === 'fields')
                                                createField(table.id);
                                            else if (tab === 'indexes')
                                                createIndex(table.id);
                                            else
                                                createCheckConstraint(table.id);
                                        }}
                                    >
                                        <Plus className="size-4" />
                                        {tab === 'fields'
                                            ? text.addField
                                            : tab === 'indexes'
                                              ? text.addIndex
                                              : text.addCheck}
                                    </Button>
                                ) : null}
                            </div>

                            <TabsContent
                                value="fields"
                                className="mt-2 min-h-0 flex-1 overflow-auto rounded-md border data-[state=inactive]:hidden"
                            >
                                <div className="min-w-[1060px]">
                                    <div
                                        className={`${fieldGridColumns} sticky top-0 z-10 border-b bg-background px-1 py-1.5 text-xs font-medium text-muted-foreground`}
                                    >
                                        {text.columns.map((c, i) => (
                                            <span
                                                key={i}
                                                className={cn(
                                                    i >= 4 &&
                                                        i <= 7 &&
                                                        'text-center'
                                                )}
                                            >
                                                {c}
                                            </span>
                                        ))}
                                    </div>
                                    <DndContext
                                        sensors={sensors}
                                        collisionDetection={closestCenter}
                                        onDragEnd={handleDragEnd}
                                    >
                                        <SortableContext
                                            items={table.fields}
                                            strategy={
                                                verticalListSortingStrategy
                                            }
                                        >
                                            <div className="flex flex-col py-1">
                                                {table.fields.map((field) => (
                                                    <EditorFieldRow
                                                        key={field.id}
                                                        table={table}
                                                        field={field}
                                                        databaseType={
                                                            databaseType
                                                        }
                                                        readonly={!!readonly}
                                                        labels={text.row}
                                                        updateField={(attrs) =>
                                                            handleFieldUpdate(
                                                                field.id,
                                                                attrs
                                                            )
                                                        }
                                                        removeField={() =>
                                                            removeField(
                                                                table.id,
                                                                field.id
                                                            )
                                                        }
                                                    />
                                                ))}
                                            </div>
                                        </SortableContext>
                                    </DndContext>
                                    {!readonly ? (
                                        <Button
                                            variant="ghost"
                                            className="m-1 h-8 gap-1 px-2 text-xs"
                                            onClick={() =>
                                                createField(table.id)
                                            }
                                        >
                                            <Plus className="size-4 text-muted-foreground" />
                                            {text.addField}
                                        </Button>
                                    ) : null}
                                </div>
                            </TabsContent>

                            {!table.isView ? (
                                <TabsContent
                                    value="indexes"
                                    className="mt-2 min-h-0 flex-1 overflow-auto rounded-md border data-[state=inactive]:hidden"
                                >
                                    {sortedIndexes.length ? (
                                        <div className="min-w-[760px]">
                                            <div
                                                className={`${indexGridColumns(databaseType)} sticky top-0 z-10 border-b bg-background px-1 py-1.5 text-xs font-medium text-muted-foreground`}
                                            >
                                                <span>
                                                    {text.indexColumns.name}
                                                </span>
                                                <span>
                                                    {text.indexColumns.fields}
                                                </span>
                                                {databaseIndexTypes[
                                                    databaseType
                                                ] ? (
                                                    <span>
                                                        {text.indexColumns.type}
                                                    </span>
                                                ) : null}
                                                <span className="text-center">
                                                    {text.indexColumns.unique}
                                                </span>
                                                <span>
                                                    {text.indexColumns.comment}
                                                </span>
                                                <span />
                                            </div>
                                            <div className="flex flex-col py-1">
                                                {sortedIndexes.map((index) => (
                                                    <EditorIndexRow
                                                        key={index.id}
                                                        index={index}
                                                        fields={table.fields}
                                                        databaseType={
                                                            databaseType
                                                        }
                                                        readonly={!!readonly}
                                                        labels={text.indexRow}
                                                        removeIndex={() =>
                                                            removeIndex(
                                                                table.id,
                                                                index.id
                                                            )
                                                        }
                                                        updateIndex={(
                                                            attrs: Partial<DBIndex>
                                                        ) =>
                                                            updateIndex(
                                                                table.id,
                                                                index.id,
                                                                attrs
                                                            )
                                                        }
                                                    />
                                                ))}
                                            </div>
                                        </div>
                                    ) : (
                                        <p className="p-2 text-sm text-muted-foreground">
                                            {text.emptyIndexes}
                                        </p>
                                    )}
                                </TabsContent>
                            ) : null}

                            <TabsContent
                                value="checks"
                                className="mt-2 min-h-0 flex-1 overflow-auto rounded-md border p-2 data-[state=inactive]:hidden"
                            >
                                {table.checkConstraints?.length ? (
                                    <div className="flex max-w-3xl flex-col gap-1">
                                        {table.checkConstraints.map(
                                            (constraint) => (
                                                <TableCheckConstraint
                                                    key={constraint.id}
                                                    constraint={constraint}
                                                    removeConstraint={() =>
                                                        removeCheckConstraint(
                                                            table.id,
                                                            constraint.id
                                                        )
                                                    }
                                                    updateConstraint={(
                                                        attrs: Partial<DBCheckConstraint>
                                                    ) =>
                                                        updateCheckConstraint(
                                                            table.id,
                                                            constraint.id,
                                                            attrs
                                                        )
                                                    }
                                                />
                                            )
                                        )}
                                    </div>
                                ) : (
                                    <p className="p-2 text-sm text-muted-foreground">
                                        {text.emptyChecks}
                                    </p>
                                )}
                            </TabsContent>
                        </Tabs>
                    </>
                ) : null}
            </DialogContent>
        </Dialog>
    );
};
