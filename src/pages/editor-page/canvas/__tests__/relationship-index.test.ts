import { describe, expect, it } from 'vitest';
import type { DBRelationship } from '@/lib/domain/db-relationship';
import { fieldKey, getRelationshipIndex } from '../relationship-index';

const rel = (
    id: string,
    source: [string, string],
    target: [string, string],
    sourceCardinality: 'one' | 'many',
    targetCardinality: 'one' | 'many'
): DBRelationship => ({
    id,
    name: id,
    sourceTableId: source[0],
    sourceFieldId: source[1],
    targetTableId: target[0],
    targetFieldId: target[1],
    sourceCardinality,
    targetCardinality,
    createdAt: 0,
});

describe('getRelationshipIndex', () => {
    const relationships = [
        rel('r1', ['orders', 'user_id'], ['users', 'id'], 'many', 'one'),
        rel('r2', ['users', 'id'], ['profiles', 'user_id'], 'one', 'many'),
        rel('r3', ['users', 'id'], ['accounts', 'user_id'], 'one', 'one'),
        rel('r4', ['logs', 'user_id'], ['users', 'id'], 'many', 'one'),
    ];

    it('统计每个字段作为目标的关系数', () => {
        const index = getRelationshipIndex(relationships);
        expect(index.targetCounts.get(fieldKey('users', 'id'))).toBe(2);
        expect(index.targetCounts.get(fieldKey('profiles', 'user_id'))).toBe(1);
        expect(index.targetCounts.has(fieldKey('orders', 'user_id'))).toBe(
            false
        );
    });

    it('外键标在多的一侧，基数相同时标在目标', () => {
        const { foreignKeys } = getRelationshipIndex(relationships);
        expect(foreignKeys).toEqual(
            new Set([
                fieldKey('orders', 'user_id'),
                fieldKey('profiles', 'user_id'),
                fieldKey('accounts', 'user_id'),
                fieldKey('logs', 'user_id'),
            ])
        );
    });

    it('同名字段按表区分', () => {
        const { foreignKeys } = getRelationshipIndex(relationships);
        expect(foreignKeys.has(fieldKey('users', 'user_id'))).toBe(false);
    });

    it('收集两端用到的字段，并按数组缓存', () => {
        const index = getRelationshipIndex(relationships);
        expect(index.fieldIds).toEqual(new Set(['user_id', 'id']));
        expect(getRelationshipIndex(relationships)).toBe(index);
        expect(getRelationshipIndex([...relationships])).not.toBe(index);
    });
});
