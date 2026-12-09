import { useCallback, useMemo } from 'react';
import {
    canFieldsUseGinIndex,
    databaseIndexTypes,
    INDEX_TYPE_CONFIGS,
    type DBIndex,
    type IndexType,
} from '@/lib/domain/db-index';
import type { DBField } from '@/lib/domain/db-field';
import type { DatabaseType } from '@/lib/domain/database-type';

export const useIndexEditing = ({
    index,
    fields,
    databaseType,
    updateIndex,
}: {
    index: DBIndex;
    fields: DBField[];
    databaseType: DatabaseType;
    updateIndex: (attrs: Partial<DBIndex>) => void;
}) => {
    const fieldOptions = useMemo(
        () =>
            fields.map((field) => ({
                label: field.name,
                value: field.id,
            })),
        [fields]
    );

    const selectedFields = useMemo(
        () => fields.filter((f) => index.fieldIds.includes(f.id)),
        [fields, index.fieldIds]
    );

    const canUseGin = useMemo(
        () => canFieldsUseGinIndex(selectedFields),
        [selectedFields]
    );

    const availableIndexTypes = databaseIndexTypes[databaseType];

    const indexTypeOptions = useMemo(() => {
        if (!availableIndexTypes) return [];

        return INDEX_TYPE_CONFIGS.filter((config) =>
            availableIndexTypes.includes(config.value)
        ).map((config) => ({
            ...config,
            disabled: config.value === 'gin' && !canUseGin,
        }));
    }, [availableIndexTypes, canUseGin]);

    const updateIndexFields = useCallback(
        (fieldIds: string | string[]) => {
            const ids = Array.isArray(fieldIds) ? fieldIds : [fieldIds];

            // For hash indexes, only keep the last selected field
            if (index.type === 'hash' && ids.length > 0) {
                updateIndex({ fieldIds: [ids[ids.length - 1]] });
                return;
            }

            // Check if GIN is still valid with new field selection
            const newSelectedFields = fields.filter((f) => ids.includes(f.id));
            const ginStillValid = canFieldsUseGinIndex(newSelectedFields);

            if (index.type === 'gin' && !ginStillValid) {
                // Reset to btree if GIN is no longer valid
                updateIndex({ fieldIds: ids, type: 'btree' });
            } else {
                updateIndex({ fieldIds: ids });
            }
        },
        [index.type, updateIndex, fields]
    );

    const updateIndexType = useCallback(
        (newType: IndexType) => {
            // If switching to hash and multiple fields are selected, keep only the first
            if (newType === 'hash' && index.fieldIds.length > 1) {
                updateIndex({
                    type: newType,
                    fieldIds: [index.fieldIds[0]],
                });
            } else {
                updateIndex({ type: newType });
            }
        },
        [updateIndex, index.fieldIds]
    );

    const currentIndexType: IndexType = index.type || 'btree';
    const currentTypeLabel =
        indexTypeOptions.find((opt) => opt.value === currentIndexType)?.label ||
        '选择类型';

    return {
        fieldOptions,
        indexTypeOptions,
        currentIndexType,
        currentTypeLabel,
        updateIndexFields,
        updateIndexType,
    };
};
