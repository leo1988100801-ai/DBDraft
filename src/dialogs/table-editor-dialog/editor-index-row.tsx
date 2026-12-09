import React from 'react';
import { KeyRound, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/button/button';
import { Checkbox } from '@/components/checkbox/checkbox';
import { SelectBox } from '@/components/select-box/select-box';
import type { DatabaseType } from '@/lib/domain/database-type';
import type { DBField } from '@/lib/domain/db-field';
import { databaseIndexTypes, type DBIndex } from '@/lib/domain/db-index';
import { IndexTypeSelector } from '@/pages/editor-page/side-panel/tables-section/table-list/table-list-item/table-list-item-content/table-index/index-type-selector';
import { useIndexEditing } from '@/pages/editor-page/side-panel/tables-section/table-list/table-list-item/table-list-item-content/table-index/use-index-editing';
import { CommitInput } from './commit-input';
import { indexGridColumns } from './index-grid';

export interface EditorIndexRowLabels {
    indexName: string;
    selectFields: string;
    noFields: string;
    primaryKey: string;
    commentPlaceholder: string;
    deleteIndex: string;
}

export interface EditorIndexRowProps {
    index: DBIndex;
    fields: DBField[];
    databaseType: DatabaseType;
    readonly: boolean;
    labels: EditorIndexRowLabels;
    updateIndex: (attrs: Partial<DBIndex>) => void;
    removeIndex: () => void;
}

export const EditorIndexRow: React.FC<EditorIndexRowProps> = ({
    index,
    fields,
    databaseType,
    readonly,
    labels,
    updateIndex,
    removeIndex,
}) => {
    const { t } = useTranslation();
    const {
        fieldOptions,
        indexTypeOptions,
        currentIndexType,
        currentTypeLabel,
        updateIndexFields,
        updateIndexType,
    } = useIndexEditing({ index, fields, databaseType, updateIndex });
    const isPrimaryKey = !!index.isPrimaryKey;

    return (
        <div
            className={`${indexGridColumns(databaseType)} rounded-md px-1 py-0.5 hover:bg-accent/50`}
            data-index-row={index.name}
        >
            <CommitInput
                className="h-8 px-2 text-xs"
                placeholder={labels.indexName}
                value={index.name}
                readOnly={readonly || isPrimaryKey}
                onCommit={(name) =>
                    name.trim() && updateIndex({ name: name.trim() })
                }
                data-cell="index-name"
            />
            <SelectBox
                className="flex h-8 min-h-8 w-full min-w-0"
                multiple
                oneLine
                options={fieldOptions}
                placeholder={labels.selectFields}
                value={index.fieldIds}
                onChange={updateIndexFields}
                emptyPlaceholder={labels.noFields}
                keepOrder
                disabled={isPrimaryKey}
                readonly={readonly}
                modal={false}
            />
            {databaseIndexTypes[databaseType] ? (
                isPrimaryKey || !indexTypeOptions.length ? (
                    <span className="text-center text-xs text-muted-foreground">
                        —
                    </span>
                ) : (
                    <IndexTypeSelector
                        compact
                        options={indexTypeOptions}
                        value={currentIndexType}
                        label={currentTypeLabel}
                        onChange={updateIndexType}
                        readonly={readonly}
                        t={t}
                    />
                )
            ) : null}
            <div className="flex justify-center">
                {isPrimaryKey ? (
                    <span title={labels.primaryKey}>
                        <KeyRound className="size-3.5 text-muted-foreground" />
                    </span>
                ) : (
                    <Checkbox
                        checked={index.unique}
                        disabled={readonly}
                        onCheckedChange={(v) => updateIndex({ unique: !!v })}
                    />
                )}
            </div>
            <CommitInput
                className="h-8 px-2 text-xs"
                placeholder={labels.commentPlaceholder}
                value={index.comments ?? ''}
                readOnly={readonly}
                onCommit={(comments) =>
                    updateIndex({ comments: comments || null })
                }
                data-cell="index-comment"
            />
            <div className="flex items-center justify-end">
                {!readonly && !isPrimaryKey ? (
                    <Button
                        variant="ghost"
                        className="size-8 p-0 text-muted-foreground hover:text-red-700"
                        title={labels.deleteIndex}
                        onClick={removeIndex}
                    >
                        <Trash2 className="size-3.5" />
                    </Button>
                ) : null}
            </div>
        </div>
    );
};
