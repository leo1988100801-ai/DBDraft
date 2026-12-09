import React from 'react';
import { Ellipsis, Trash2, KeyRound } from 'lucide-react';
import { Button } from '@/components/button/button';
import type { DBIndex } from '@/lib/domain/db-index';
import type { DBField } from '@/lib/domain/db-field';
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from '@/components/popover/popover';
import { Separator } from '@/components/separator/separator';
import { Checkbox } from '@/components/checkbox/checkbox';
import { Label } from '@/components/label/label';
import { Input } from '@/components/input/input';
import { Textarea } from '@/components/textarea/textarea';
import { useTranslation } from 'react-i18next';
import { SelectBox } from '@/components/select-box/select-box';
import { TableIndexToggle } from './table-index-toggle';
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from '@/components/tooltip/tooltip';
import { useChartDB } from '@/hooks/use-chartdb';
import { IndexTypeSelector } from './index-type-selector';
import { useIndexEditing } from './use-index-editing';

export interface TableIndexProps {
    index: DBIndex;
    updateIndex: (attrs: Partial<DBIndex>) => void;
    removeIndex: () => void;
    fields: DBField[];
}

export const TableIndex: React.FC<TableIndexProps> = ({
    fields,
    index,
    updateIndex,
    removeIndex,
}) => {
    const { t } = useTranslation();
    const { databaseType, readonly } = useChartDB();

    const {
        fieldOptions,
        indexTypeOptions,
        currentIndexType,
        currentTypeLabel,
        updateIndexFields,
        updateIndexType,
    } = useIndexEditing({ index, fields, databaseType, updateIndex });

    return (
        <div className="relative flex flex-1 flex-row justify-between gap-2 p-1">
            {index.comments ? (
                <Tooltip>
                    <TooltipTrigger asChild>
                        <div className="absolute right-0 top-0 size-0 border-l-[10px] border-t-[10px] border-l-transparent border-t-primary" />
                    </TooltipTrigger>
                    <TooltipContent className="max-w-xs">
                        <div>
                            <div className="font-normal text-white/70 dark:text-black/70">
                                备注：
                            </div>
                            <div className="whitespace-pre-wrap break-words">
                                {index.comments}
                            </div>
                        </div>
                    </TooltipContent>
                </Tooltip>
            ) : null}
            <SelectBox
                className="flex h-8 min-h-8 min-w-0 flex-1"
                multiple
                oneLine
                options={fieldOptions}
                placeholder={t(
                    'side_panel.tables_section.table.index_select_fields'
                )}
                value={index.fieldIds}
                onChange={updateIndexFields}
                emptyPlaceholder={t(
                    'side_panel.tables_section.table.no_types_found'
                )}
                keepOrder
                disabled={index.isPrimaryKey ?? false}
                readonly={readonly}
                modal={false}
            />
            <div className="flex shrink-0 gap-1">
                {index.isPrimaryKey ? (
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <span>
                                <TableIndexToggle pressed={true} disabled>
                                    <KeyRound className="h-3.5" />
                                </TableIndexToggle>
                            </span>
                        </TooltipTrigger>
                        <TooltipContent>
                            {t('side_panel.tables_section.table.primary_key')}
                        </TooltipContent>
                    </Tooltip>
                ) : (
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <span>
                                <TableIndexToggle
                                    pressed={index.unique}
                                    onPressedChange={(value) =>
                                        updateIndex({
                                            unique: !!value,
                                        })
                                    }
                                    disabled={readonly}
                                >
                                    U
                                </TableIndexToggle>
                            </span>
                        </TooltipTrigger>
                        <TooltipContent>
                            {t(
                                'side_panel.tables_section.table.index_actions.unique'
                            )}
                        </TooltipContent>
                    </Tooltip>
                )}
                {!index.isPrimaryKey ? (
                    <Popover>
                        <PopoverTrigger asChild>
                            <Button
                                variant="ghost"
                                className="h-8 w-[32px] p-2 text-slate-500 hover:bg-primary-foreground hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                            >
                                <Ellipsis className="size-3.5" />
                            </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-52">
                            <div className="flex flex-col gap-2">
                                <div className="text-sm font-semibold">
                                    {t(
                                        'side_panel.tables_section.table.index_actions.title'
                                    )}
                                </div>
                                <Separator orientation="horizontal" />
                                <div className="flex flex-col gap-2">
                                    <Label
                                        htmlFor="width"
                                        className="text-subtitle"
                                    >
                                        {t(
                                            'side_panel.tables_section.table.index_actions.name'
                                        )}
                                    </Label>
                                    <Input
                                        value={index.name}
                                        onChange={(value) =>
                                            updateIndex({
                                                name: value.target.value,
                                            })
                                        }
                                        readOnly={readonly}
                                    />
                                </div>
                                <div className="mt-2 flex items-center justify-between">
                                    <Label
                                        htmlFor="width"
                                        className="text-subtitle"
                                    >
                                        {t(
                                            'side_panel.tables_section.table.index_actions.unique'
                                        )}
                                    </Label>
                                    <Checkbox
                                        checked={index.unique}
                                        onCheckedChange={(value) =>
                                            updateIndex({
                                                unique: !!value,
                                            })
                                        }
                                        disabled={readonly}
                                    />
                                </div>
                                {indexTypeOptions.length > 0 && (
                                    <IndexTypeSelector
                                        options={indexTypeOptions}
                                        value={currentIndexType}
                                        label={currentTypeLabel}
                                        onChange={updateIndexType}
                                        readonly={readonly}
                                        t={t}
                                    />
                                )}
                                <div className="flex flex-col gap-2">
                                    <Label
                                        htmlFor="width"
                                        className="text-subtitle"
                                    >
                                        备注
                                    </Label>
                                    <Textarea
                                        value={index.comments ?? ''}
                                        onChange={(e) =>
                                            updateIndex({
                                                comments:
                                                    e.target.value || null,
                                            })
                                        }
                                        placeholder="没有备注"
                                        className="w-full rounded-md bg-muted text-sm"
                                        readOnly={readonly}
                                    />
                                </div>
                                {!readonly && (
                                    <>
                                        <Separator orientation="horizontal" />
                                        <Button
                                            variant="outline"
                                            className="flex gap-2 !text-red-700"
                                            onClick={removeIndex}
                                        >
                                            <Trash2 className="size-3.5 text-red-700" />
                                            {t(
                                                'side_panel.tables_section.table.index_actions.delete_index'
                                            )}
                                        </Button>
                                    </>
                                )}
                            </div>
                        </PopoverContent>
                    </Popover>
                ) : (
                    <div className="h-8 w-[32px]" />
                )}
            </div>
        </div>
    );
};
