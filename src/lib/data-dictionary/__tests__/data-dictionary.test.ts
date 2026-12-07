import { describe, expect, it } from 'vitest';
import { DatabaseType } from '@/lib/domain/database-type';
import type { Diagram } from '@/lib/domain/diagram';
import type { DBField } from '@/lib/domain/db-field';
import type { DBTable } from '@/lib/domain/db-table';
import { buildDictionary } from '../dictionary-model';
import { generateDescriptions, parseDescriptions } from '../dictionary-ai';
import { buildDictionaryDocx } from '../dictionary-docx';

const field = (
    id: string,
    name: string,
    type: string,
    extra: Partial<DBField> = {}
): DBField => ({
    id,
    name,
    type: { id: type, name: type },
    primaryKey: false,
    unique: false,
    nullable: true,
    createdAt: 0,
    ...extra,
});

const table = (
    id: string,
    name: string,
    fields: DBField[],
    extra: Partial<DBTable> = {}
): DBTable => ({
    id,
    name,
    x: 0,
    y: 0,
    fields,
    indexes: [],
    color: '#ccc',
    isView: false,
    createdAt: 0,
    ...extra,
});

const diagram: Diagram = {
    id: 'd',
    name: '商城',
    databaseType: DatabaseType.MYSQL,
    tables: [
        table(
            'u',
            'biz_user',
            [
                field('u1', 'id', 'bigint', { primaryKey: true }),
                field('u2', 'name', 'varchar', {
                    characterMaximumLength: '64',
                    comments: '用户名',
                }),
            ],
            { group: '用户', comments: '用户表' }
        ),
        table(
            'o',
            'biz_order',
            [
                field('o1', 'id', 'bigint', { primaryKey: true }),
                field('o2', 'user_id', 'bigint'),
                field('o3', 'amount', 'decimal', { precision: 18, scale: 2 }),
            ],
            {
                group: '订单',
                indexes: [
                    {
                        id: 'i1',
                        name: 'idx_user',
                        unique: false,
                        fieldIds: ['o2'],
                        createdAt: 0,
                    },
                ],
            }
        ),
        table('l', 'sys_log', [field('l1', 'id', 'bigint')]),
        table('v', 'v_order', [field('v1', 'id', 'bigint')], {
            group: '订单',
            isView: true,
        }),
    ],
    relationships: [
        {
            id: 'r',
            name: 'fk',
            sourceTableId: 'u',
            sourceFieldId: 'u1',
            targetTableId: 'o',
            targetFieldId: 'o2',
            sourceCardinality: 'one',
            targetCardinality: 'many',
            createdAt: 0,
        },
    ],
    createdAt: new Date(0),
    updatedAt: new Date(0),
};

describe('buildDictionary', () => {
    it('groups tables, formats types and describes relations', () => {
        const groups = buildDictionary(diagram, {
            includeViews: false,
            groupComments: { 订单: '交易相关' },
        });
        expect(groups.map((g) => g.name)).toEqual(['订单', '用户', null]);
        const order = groups[0].tables[0];
        expect(groups[0].comment).toBe('交易相关');
        expect(groups[0].tables).toHaveLength(1);
        expect(order.fields.map((f) => f.type)).toEqual([
            'bigint',
            'bigint',
            'decimal(18,2)',
        ]);
        expect(order.indexes[0].columns).toEqual(['user_id']);
        expect(order.relations).toEqual(['user_id → biz_user.id（多对一）']);
        expect(groups[1].tables[0].fields[1].type).toBe('varchar(64)');
    });

    it('limits to chosen groups', () => {
        const groups = buildDictionary(diagram, { groups: [null] });
        expect(groups).toHaveLength(1);
        expect(groups[0].tables.map((t) => t.label)).toEqual(['sys_log']);
    });
});

describe('dictionary AI', () => {
    it('parses fenced JSON and maps by table name', async () => {
        expect(
            parseDescriptions(
                '```json\n{"tables":[{"name":"biz_user","description":"记录用户"}]}\n```'
            )
        ).toEqual({ biz_user: '记录用户' });

        const tables = buildDictionary(diagram).flatMap((g) => g.tables);
        const calls: string[] = [];
        const result = await generateDescriptions({
            bridge: {
                completeJson: async ({ user }) => {
                    calls.push(user);
                    return {
                        ok: true,
                        text: JSON.stringify({
                            tables: [
                                { name: 'biz_order', description: '订单' },
                            ],
                        }),
                    };
                },
            },
            tables,
            databaseLabel: 'MySQL',
            onProgress: () => undefined,
            isCancelled: () => false,
        });
        expect(calls).toHaveLength(1);
        expect(calls[0]).toContain('表 biz_order');
        expect(result.descriptions).toEqual({ o: '订单' });
    });
});

describe('buildDictionaryDocx', () => {
    it('produces a Word document', async () => {
        const blob = await buildDictionaryDocx(buildDictionary(diagram), {
            title: '商城 数据字典',
            databaseLabel: 'MySQL',
            includeIndexes: true,
            includeRelations: true,
            descriptions: { o: '订单主表' },
        });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        expect(bytes.length).toBeGreaterThan(1000);
        expect(String.fromCharCode(bytes[0], bytes[1])).toBe('PK');
    });
});
