import React, { useMemo } from 'react';
import { GripVertical, Trash2 } from 'lucide-react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Button } from '@/components/button/button';
import { Checkbox } from '@/components/checkbox/checkbox';
import { Input } from '@/components/input/input';
import { SelectBox } from '@/components/select-box/select-box';
import { useUpdateTableField } from '@/hooks/use-update-table-field';
import {
    autoIncrementAlwaysOn,
    findDataTypeDataById,
    requiresNotNull,
    supportsAutoIncrementDataType,
} from '@/lib/data/data-types/data-types';
import { generateDBFieldSuffix, type DBField } from '@/lib/domain/db-field';
import type { DatabaseType, DBTable } from '@/lib/domain';
import { TableFieldPopover } from '@/pages/editor-page/side-panel/tables-section/table-list/table-list-item/table-list-item-content/table-field/table-field-modal/table-field-modal';
import { CommitInput } from './commit-input';

export const fieldGridColumns =
    'grid grid-cols-[20px_minmax(150px,1.3fr)_minmax(170px,1.3fr)_72px_60px_44px_44px_44px_44px_minmax(110px,1fr)_minmax(170px,2fr)_64px] items-center gap-x-2';

export interface EditorFieldRowLabels {
    fieldName: string;
    fieldType: string;
    noTypes: string;
    lengthPlaceholder: string;
    scalePlaceholder: string;
    defaultPlaceholder: string;
    commentPlaceholder: string;
    deleteField: string;
}

export interface EditorFieldRowProps {
    table: DBTable;
    field: DBField;
    databaseType: DatabaseType;
    readonly: boolean;
    labels: EditorFieldRowLabels;
    updateField: (attrs: Partial<DBField>) => void;
    removeField: () => void;
}

const parseNumber = (value: string): number | null => {
    const n = parseInt(value.trim(), 10);
    return Number.isFinite(n) && n >= 0 ? n : null;
};

const numberText = (value: number | null | undefined) =>
    value !== undefined && value !== null ? String(value) : '';

const EmptyCell: React.FC = () => (
    <span className="text-center text-xs text-muted-foreground">—</span>
);

export const EditorFieldRow: React.FC<EditorFieldRowProps> = ({
    table,
    field,
    databaseType,
    readonly,
    labels,
    updateField,
    removeField,
}) => {
    const { attributes, listeners, setNodeRef, transform, transition } =
        useSortable({ id: field.id });

    const {
        dataFieldOptions,
        handleDataTypeChange,
        handlePrimaryKeyToggle,
        handleNullableToggle,
        handleNameChange,
        generateFieldSuffix,
        fieldName,
        nullable,
        primaryKey,
    } = useUpdateTableField(table, field, updateField);

    const dataType = useMemo(
        () => findDataTypeDataById(field.type.id, databaseType),
        [field.type.id, databaseType]
    );
    const attrs = dataType?.fieldAttributes;
    const typeRequiresNotNull = requiresNotNull(field.type.name);
    const supportsIncrement = supportsAutoIncrementDataType(field.type.name);
    const forceIncrement = autoIncrementAlwaysOn(field.type.name) && !nullable;
    const isOnlyPrimaryKey =
        field.primaryKey &&
        !table.fields.some((f) => f.id !== field.id && f.primaryKey);

    const lengthCell = attrs?.hasCharMaxLength ? (
        <CommitInput
            className="h-8 px-2 text-xs"
            placeholder={labels.lengthPlaceholder}
            value={field.characterMaximumLength ?? ''}
            readOnly={readonly}
            onCommit={(v) =>
                updateField({ characterMaximumLength: v.trim() || null })
            }
            data-cell="length"
        />
    ) : attrs?.precision ? (
        <CommitInput
            className="h-8 px-2 text-xs"
            placeholder={labels.lengthPlaceholder}
            inputMode="numeric"
            value={numberText(field.precision)}
            readOnly={readonly}
            onCommit={(v) => updateField({ precision: parseNumber(v) })}
            data-cell="length"
        />
    ) : (
        <EmptyCell />
    );

    const scaleCell = attrs?.scale ? (
        <CommitInput
            className="h-8 px-2 text-xs"
            placeholder={labels.scalePlaceholder}
            inputMode="numeric"
            value={numberText(field.scale)}
            readOnly={readonly}
            onCommit={(v) => updateField({ scale: parseNumber(v) })}
            data-cell="scale"
        />
    ) : (
        <EmptyCell />
    );

    return (
        <div
            ref={setNodeRef}
            style={{
                transform: CSS.Translate.toString(transform),
                transition,
            }}
            {...attributes}
            className={`${fieldGridColumns} rounded-md px-1 py-0.5 hover:bg-accent/50`}
            data-field-row={field.name}
        >
            {!readonly ? (
                <div
                    className="flex cursor-move items-center justify-center"
                    {...listeners}
                >
                    <GripVertical className="size-3.5 text-muted-foreground" />
                </div>
            ) : (
                <div />
            )}
            <Input
                className="h-8 focus-visible:ring-0"
                placeholder={labels.fieldName}
                value={fieldName}
                onChange={(e) => handleNameChange(e.target.value)}
                readOnly={readonly}
            />
            <SelectBox
                className="flex h-8 min-h-8 w-full"
                popoverClassName="min-w-[350px]"
                options={dataFieldOptions}
                placeholder={labels.fieldType}
                value={field.type.id}
                valueSuffix={generateDBFieldSuffix(field, { databaseType })}
                optionSuffix={(option) => generateFieldSuffix(option.value)}
                onChange={handleDataTypeChange}
                emptyPlaceholder={labels.noTypes}
                readonly={readonly}
                modal
            />
            {lengthCell}
            {scaleCell}
            <div className="flex justify-center">
                <Checkbox
                    checked={!nullable}
                    disabled={readonly || typeRequiresNotNull || primaryKey}
                    onCheckedChange={(v) => handleNullableToggle(!v)}
                />
            </div>
            <div className="flex justify-center">
                <Checkbox
                    checked={primaryKey}
                    disabled={readonly}
                    onCheckedChange={(v) => handlePrimaryKeyToggle(!!v)}
                />
            </div>
            <div className="flex justify-center">
                <Checkbox
                    checked={field.unique || isOnlyPrimaryKey}
                    disabled={readonly || isOnlyPrimaryKey}
                    onCheckedChange={(v) => updateField({ unique: !!v })}
                />
            </div>
            <div className="flex justify-center">
                {supportsIncrement ? (
                    <Checkbox
                        checked={forceIncrement || !!field.increment}
                        disabled={readonly || nullable || forceIncrement}
                        onCheckedChange={(v) =>
                            updateField({ increment: !!v || undefined })
                        }
                    />
                ) : (
                    <span className="text-xs text-muted-foreground">—</span>
                )}
            </div>
            <CommitInput
                className="h-8 px-2 text-xs"
                placeholder={labels.defaultPlaceholder}
                value={field.default ?? ''}
                readOnly={readonly}
                onCommit={(v) => updateField({ default: v.trim() || null })}
            />
            <CommitInput
                className="h-8 px-2 text-xs"
                placeholder={labels.commentPlaceholder}
                value={field.comments ?? ''}
                readOnly={readonly}
                onCommit={(v) => updateField({ comments: v })}
            />
            <div className="flex items-center justify-end">
                <TableFieldPopover
                    field={field}
                    table={table}
                    updateField={updateField}
                    removeField={removeField}
                    databaseType={databaseType}
                />
                {!readonly ? (
                    <Button
                        variant="ghost"
                        className="size-8 p-0 text-muted-foreground hover:text-red-700"
                        title={labels.deleteField}
                        onClick={removeField}
                    >
                        <Trash2 className="size-3.5" />
                    </Button>
                ) : null}
            </div>
        </div>
    );
};
