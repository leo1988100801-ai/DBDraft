import type { DBRelationship } from '@/lib/domain/db-relationship';

export interface RelationshipIndex {
    /** Relationships ending at a field, keyed by `fieldKey(tableId, fieldId)` */
    targetCounts: Map<string, number>;
    /** Fields that hold the foreign key, keyed by `fieldKey(tableId, fieldId)` */
    foreignKeys: Set<string>;
    /** Every field id used by a relationship, on either side */
    fieldIds: Set<string>;
}

export const fieldKey = (tableId: string, fieldId: string) =>
    `${tableId}\u0000${fieldId}`;

const cache = new WeakMap<DBRelationship[], RelationshipIndex>();

/**
 * Lookups each table node and field would otherwise compute by scanning all relationships, which
 * is fields × relationships work on every render of a large diagram. Cached per relationships array.
 */
export const getRelationshipIndex = (
    relationships: DBRelationship[]
): RelationshipIndex => {
    const cached = cache.get(relationships);
    if (cached) return cached;

    const index: RelationshipIndex = {
        targetCounts: new Map(),
        foreignKeys: new Set(),
        fieldIds: new Set(),
    };
    for (const rel of relationships) {
        const target = fieldKey(rel.targetTableId, rel.targetFieldId);
        index.targetCounts.set(
            target,
            (index.targetCounts.get(target) ?? 0) + 1
        );
        // FK goes on the "many" side when cardinalities differ, on the target otherwise;
        // the only case where it is on the source is many:one.
        const fkOnSource =
            rel.sourceCardinality === 'many' && rel.targetCardinality === 'one';
        index.foreignKeys.add(
            fkOnSource ? fieldKey(rel.sourceTableId, rel.sourceFieldId) : target
        );
        if (rel.sourceFieldId) index.fieldIds.add(rel.sourceFieldId);
        if (rel.targetFieldId) index.fieldIds.add(rel.targetFieldId);
    }
    cache.set(relationships, index);
    return index;
};
