import type { DBField, DBIndex, IndexType } from '@/lib/domain';
import { INDEX_TYPES } from '@/lib/domain/db-index';
import type { AggregatedIndexInfo } from '../metadata-types/index-info';
import { generateId } from '@/lib/utils';

/** Unknown types (ClickHouse sends '') would make the diagram fail validation. */
const indexType = (value?: string | null): IndexType | undefined => {
    const lower = value?.toLowerCase();
    return INDEX_TYPES.find((type) => type === lower);
};

export const createIndexesFromMetadata = ({
    aggregatedIndexes,
    fields,
}: {
    aggregatedIndexes: AggregatedIndexInfo[];
    fields: DBField[];
}): DBIndex[] =>
    aggregatedIndexes.map(
        (idx): DBIndex => ({
            id: generateId(),
            name: idx.name,
            unique: Boolean(idx.unique),
            fieldIds: idx.columns
                .sort((a, b) => a.position - b.position)
                .map((c) => fields.find((f) => f.name === c.name)?.id)
                .filter((id): id is string => id !== undefined),
            createdAt: Date.now(),
            type: indexType(idx.index_type),
        })
    );
