import React, { useMemo, useState } from 'react';
import { ArrowLeft, ArrowLeftToLine, ArrowRightToLine } from 'lucide-react';
import { Button } from '@/components/button/button';
import { CodeSnippet } from '@/components/code-snippet/code-snippet';
import {
    Tabs,
    TabsContent,
    TabsList,
    TabsTrigger,
} from '@/components/tabs/tabs';
import { cn } from '@/lib/utils';
import type { DatabaseType } from '@/lib/domain/database-type';
import type { DBField } from '@/lib/domain/db-field';
import {
    displayFieldType,
    listFieldDiffRows,
    listIndexDiffRows,
    type FieldChangeKind,
    type FieldDiffRow,
    type TableDiffRow,
} from '@/lib/desktop/schema-compare';
import {
    changeText,
    statusClass,
    statusText,
    toDatabaseText,
    toModelText,
} from './compare-text';

export interface CompareDetailProps {
    row: TableDiffRow;
    databaseType: DatabaseType;
    sql: string;
    executableCount: number;
    busy: boolean;
    onBack: () => void;
    onSyncToModel: () => void;
    onSyncToDatabase: () => void;
}

type Side = 'design' | 'db';

const sideCells = (
    field: DBField | undefined,
    databaseType: DatabaseType
): Record<FieldChangeKind | 'keys', string> => {
    if (!field) {
        return {
            type: '',
            nullable: '',
            default: '',
            comments: '',
            primaryKey: '',
            unique: '',
            keys: '',
        };
    }
    const keys = [
        field.primaryKey ? '主键' : '',
        field.unique && !field.primaryKey ? '唯一' : '',
    ]
        .filter(Boolean)
        .join('、');
    return {
        type: displayFieldType(field, databaseType),
        nullable: field.nullable ? '是' : '否',
        default: field.default ?? '',
        comments: field.comments ?? '',
        primaryKey: field.primaryKey ? '主键' : '',
        unique: field.unique ? '唯一' : '',
        keys,
    };
};

const columns: { kind: FieldChangeKind | 'keys'; label: string }[] = [
    { kind: 'type', label: '类型' },
    { kind: 'nullable', label: '可空' },
    { kind: 'default', label: '默认值' },
    { kind: 'keys', label: '键' },
    { kind: 'comments', label: '注释' },
];

const cellChanged = (row: FieldDiffRow, kind: FieldChangeKind | 'keys') =>
    kind === 'keys'
        ? row.changes.includes('primaryKey') || row.changes.includes('unique')
        : row.changes.includes(kind);

const rowState = (row: FieldDiffRow) =>
    !row.db
        ? { text: '仅模型有', className: 'bg-red-50 dark:bg-red-950/40' }
        : !row.design
          ? {
                text: '仅数据库有',
                className: 'bg-green-50 dark:bg-green-950/40',
            }
          : row.changes.length
            ? {
                  text: row.changes.map((c) => changeText[c]).join('、'),
                  className: '',
              }
            : { text: '', className: '' };

export const CompareDetail: React.FC<CompareDetailProps> = ({
    row,
    databaseType,
    sql,
    executableCount,
    busy,
    onBack,
    onSyncToModel,
    onSyncToDatabase,
}) => {
    const [onlyDiff, setOnlyDiff] = useState(false);
    const fields = useMemo(() => listFieldDiffRows(row), [row]);
    const indexes = useMemo(
        () => listIndexDiffRows(row, databaseType),
        [row, databaseType]
    );
    const shownFields = onlyDiff
        ? fields.filter((f) => !f.design || !f.db || f.changes.length)
        : fields;
    const diffFieldCount = fields.filter(
        (f) => !f.design || !f.db || f.changes.length
    ).length;
    const indexDiffCount = indexes.filter((i) => !i.inDesign || !i.inDb).length;

    const renderSide = (field: FieldDiffRow, side: Side) => {
        const cells = sideCells(
            side === 'design' ? field.design : field.db,
            databaseType
        );
        const missing = side === 'design' ? !field.design : !field.db;
        return columns.map(({ kind }, i) => (
            <td
                key={`${side}-${kind}`}
                className={cn(
                    'max-w-[220px] truncate border-b px-2 py-1',
                    i === 0 && 'border-l',
                    missing && 'text-muted-foreground',
                    cellChanged(field, kind) &&
                        'bg-yellow-100 font-medium text-yellow-900 dark:bg-yellow-900/40 dark:text-yellow-200'
                )}
                title={cells[kind]}
            >
                {missing && i === 0 ? '（无）' : cells[kind]}
            </td>
        ));
    };

    return (
        <div className="flex min-h-0 flex-1 flex-col gap-3" data-compare-detail>
            <div className="flex flex-wrap items-center gap-2">
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="gap-1"
                    onClick={onBack}
                >
                    <ArrowLeft className="size-4" />
                    返回列表
                </Button>
                <span className="text-base font-semibold">{row.label}</span>
                <span
                    className={cn(
                        'rounded px-1.5 py-0.5 text-xs',
                        statusClass[row.status]
                    )}
                >
                    {statusText[row.status]}
                </span>
                {row.isView ? (
                    <span className="text-xs text-muted-foreground">
                        {row.isMaterializedView ? '物化视图' : '视图'}
                    </span>
                ) : null}
                <div className="flex-1" />
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="gap-1"
                    disabled={busy || row.status === 'same'}
                    onClick={onSyncToModel}
                    title="用数据库中的结构更新模型（位置、颜色、分组保留，可撤销）"
                >
                    <ArrowLeftToLine className="size-4" />
                    数据库 → 模型：{toModelText(row)}
                </Button>
                <Button
                    type="button"
                    size="sm"
                    className="gap-1"
                    disabled={busy || row.status === 'same'}
                    onClick={onSyncToDatabase}
                    title={
                        row.status === 'dbOnly'
                            ? '不会在数据库执行 DROP，只生成参考 SQL'
                            : '预览并执行变更 SQL'
                    }
                >
                    <ArrowRightToLine className="size-4" />
                    模型 → 数据库：{toDatabaseText(row)}
                    {executableCount ? `（${executableCount} 条）` : ''}
                </Button>
            </div>

            <div className="grid grid-cols-2 gap-2 text-sm">
                <div
                    className={cn(
                        'rounded-md border p-2',
                        row.commentChanged && 'border-yellow-400'
                    )}
                >
                    <div className="text-xs text-muted-foreground">
                        模型表注释
                    </div>
                    <div className="truncate">
                        {row.design
                            ? row.design.comments || '（空）'
                            : '（模型中没有这张表）'}
                    </div>
                </div>
                <div
                    className={cn(
                        'rounded-md border p-2',
                        row.commentChanged && 'border-yellow-400'
                    )}
                >
                    <div className="text-xs text-muted-foreground">
                        数据库表注释
                    </div>
                    <div className="truncate">
                        {row.db
                            ? row.db.comments || '（空）'
                            : '（数据库中没有这张表）'}
                    </div>
                </div>
            </div>

            <Tabs
                defaultValue="fields"
                className="flex min-h-0 flex-1 flex-col"
            >
                <div className="flex items-center gap-3">
                    <TabsList>
                        <TabsTrigger value="fields">
                            字段对比（{diffFieldCount} 处差异）
                        </TabsTrigger>
                        <TabsTrigger value="indexes">
                            索引对比（{indexDiffCount} 处差异）
                        </TabsTrigger>
                        <TabsTrigger value="sql">变更 SQL</TabsTrigger>
                    </TabsList>
                    <label className="flex items-center gap-1 text-xs text-muted-foreground">
                        <input
                            type="checkbox"
                            checked={onlyDiff}
                            onChange={(e) => setOnlyDiff(e.target.checked)}
                        />
                        只看有差异的字段
                    </label>
                </div>
                <TabsContent
                    value="fields"
                    className="mt-2 min-h-0 flex-1 overflow-auto rounded-md border"
                >
                    <table className="w-full border-collapse text-xs">
                        <thead className="sticky top-0 z-10 bg-background">
                            <tr>
                                <th
                                    rowSpan={2}
                                    className="border-b px-2 py-1 text-left"
                                >
                                    字段名
                                </th>
                                <th
                                    colSpan={columns.length}
                                    className="border-b border-l px-2 py-1 text-center"
                                >
                                    模型
                                </th>
                                <th
                                    colSpan={columns.length}
                                    className="border-b border-l px-2 py-1 text-center"
                                >
                                    数据库
                                </th>
                                <th
                                    rowSpan={2}
                                    className="border-b border-l px-2 py-1 text-left"
                                >
                                    差异
                                </th>
                            </tr>
                            <tr>
                                {(['design', 'db'] as Side[]).map((side) =>
                                    columns.map(({ kind, label }, i) => (
                                        <th
                                            key={`${side}-${kind}`}
                                            className={cn(
                                                'border-b px-2 py-1 text-left font-normal text-muted-foreground',
                                                i === 0 && 'border-l'
                                            )}
                                        >
                                            {label}
                                        </th>
                                    ))
                                )}
                            </tr>
                        </thead>
                        <tbody>
                            {shownFields.map((field, index) => {
                                const state = rowState(field);
                                return (
                                    <tr
                                        key={`${field.name}-${index}`}
                                        className={state.className}
                                        data-field-row={field.name}
                                    >
                                        <td className="border-b px-2 py-1 font-medium">
                                            {field.name}
                                        </td>
                                        {renderSide(field, 'design')}
                                        {renderSide(field, 'db')}
                                        <td className="border-b border-l px-2 py-1 text-muted-foreground">
                                            {state.text}
                                        </td>
                                    </tr>
                                );
                            })}
                            {shownFields.length === 0 ? (
                                <tr>
                                    <td
                                        colSpan={columns.length * 2 + 2}
                                        className="px-2 py-6 text-center text-muted-foreground"
                                    >
                                        字段完全一致
                                    </td>
                                </tr>
                            ) : null}
                        </tbody>
                    </table>
                </TabsContent>
                <TabsContent
                    value="indexes"
                    className="mt-2 min-h-0 flex-1 overflow-auto rounded-md border"
                >
                    <table className="w-full border-collapse text-xs">
                        <thead className="sticky top-0 bg-background">
                            <tr>
                                <th className="border-b px-2 py-1 text-left">
                                    索引
                                </th>
                                <th className="border-b border-l px-2 py-1 text-center">
                                    模型
                                </th>
                                <th className="border-b border-l px-2 py-1 text-center">
                                    数据库
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {indexes.map((index) => (
                                <tr
                                    key={index.signature}
                                    className={
                                        !index.inDb
                                            ? 'bg-red-50 dark:bg-red-950/40'
                                            : !index.inDesign
                                              ? 'bg-green-50 dark:bg-green-950/40'
                                              : ''
                                    }
                                >
                                    <td className="border-b px-2 py-1">
                                        {index.text}
                                    </td>
                                    <td className="border-b border-l px-2 py-1 text-center">
                                        {index.inDesign ? '有' : '—'}
                                    </td>
                                    <td className="border-b border-l px-2 py-1 text-center">
                                        {index.inDb ? '有' : '—'}
                                    </td>
                                </tr>
                            ))}
                            {indexes.length === 0 ? (
                                <tr>
                                    <td
                                        colSpan={3}
                                        className="px-2 py-6 text-center text-muted-foreground"
                                    >
                                        两边都没有索引
                                    </td>
                                </tr>
                            ) : null}
                        </tbody>
                    </table>
                </TabsContent>
                <TabsContent value="sql" className="mt-2 min-h-0 flex-1">
                    <CodeSnippet
                        className="h-full"
                        code={sql}
                        language="sql"
                        allowCopy
                    />
                </TabsContent>
            </Tabs>
        </div>
    );
};
