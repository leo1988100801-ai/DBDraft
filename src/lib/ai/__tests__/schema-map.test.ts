import { describe, expect, it } from 'vitest';
import { DatabaseType } from '@/lib/domain/database-type';
import type { Diagram } from '@/lib/domain/diagram';
import type { DBField } from '@/lib/domain/db-field';
import type { DBRelationship } from '@/lib/domain/db-relationship';
import type { DBTable } from '@/lib/domain/db-table';
import { buildStructureMap } from '../schema-map';

let seq = 0;
const field = (
    name: string,
    type: string,
    extra: Partial<DBField> = {}
): DBField => ({
    id: `f${++seq}`,
    name,
    type: { id: type, name: type },
    primaryKey: false,
    unique: false,
    nullable: true,
    createdAt: 0,
    ...extra,
});

const table = (
    name: string,
    fields: DBField[],
    extra: Partial<DBTable> = {}
): DBTable => ({
    id: `t_${name}`,
    name,
    x: 0,
    y: 0,
    fields,
    indexes: [],
    color: '',
    isView: false,
    createdAt: 0,
    ...extra,
});

const pk = (name: string, type = 'bigint') =>
    field(name, type, { primaryKey: true, nullable: false });

const diagram = (
    tables: DBTable[],
    relationships: DBRelationship[] = []
): Diagram => ({
    id: 'd',
    name: '测试',
    databaseType: DatabaseType.POSTGRESQL,
    tables,
    relationships,
    createdAt: new Date(0),
    updatedAt: new Date(0),
});

const relation = (
    from: DBTable,
    fromField: string,
    to: DBTable,
    toField: string
): DBRelationship => ({
    id: `r${++seq}`,
    name: `fk_${from.name}_${fromField}`,
    sourceTableId: to.id,
    sourceFieldId: to.fields.find((f) => f.name === toField)!.id,
    targetTableId: from.id,
    targetFieldId: from.fields.find((f) => f.name === fromField)!.id,
    sourceCardinality: 'one',
    targetCardinality: 'many',
    createdAt: 0,
});

describe('库表地图的结构部分', () => {
    const member = table(
        'member',
        [
            pk('id'),
            field('name', 'varchar', { comments: '会员名' }),
            field('status', 'smallint', { comments: '状态 1-正常 2-冻结' }),
            field('level', 'int'),
            field('remark', 'text', { comments: 'A 表的 B 字段' }),
            field('created_at', 'timestamptz'),
            field('is_deleted', 'smallint', { comments: '1 已删除，0 正常' }),
        ],
        { comments: '会员', group: '会员' }
    );
    const order = table(
        'biz_order',
        [
            pk('order_id'),
            field('member_id', 'bigint'),
            field('pay_time', 'timestamp'),
            field('deleted_at', 'timestamp'),
        ],
        { comments: '订单' }
    );
    const item = table('order_item', [
        pk('id'),
        field('order_id', 'bigint'),
        field('sku_code', 'varchar'),
    ]);
    const role = table('auth_role', [
        pk('role_id', 'varchar'),
        field('parent_id', 'varchar', { comments: '上级角色' }),
        field('forbidden_flag', 'int', { comments: '禁用状态 0可用，1禁用' }),
    ]);

    const map = buildStructureMap(
        diagram(
            [member, order, item, role],
            [relation(order, 'member_id', member, 'id')]
        )
    );
    const of = (key: string) => map.find((t) => t.key === key)!;

    it('找出主键、时间字段、状态字段和软删除字段', () => {
        expect(of('member')).toMatchObject({
            kind: 'table',
            comment: '会员',
            group: '会员',
            fieldCount: 7,
            primaryKey: ['id'],
            timeFields: ['created_at'],
            softDelete: { field: 'is_deleted', hint: '1 已删除，0 正常' },
        });
        expect(of('member').statusFields.map((s) => s.name)).toEqual([
            'status',
            'level',
        ]);
        expect(of('auth_role').statusFields).toEqual([
            { name: 'forbidden_flag', comment: '禁用状态 0可用，1禁用' },
        ]);
        expect(of('biz_order').softDelete).toEqual({
            field: 'deleted_at',
            hint: 'deleted_at 为空表示未删除',
        });
        expect(of('biz_order').timeFields).toEqual(['pay_time']);
    });

    it('关系图上的关系和被引用的表', () => {
        expect(of('biz_order').relations).toContainEqual({
            field: 'member_id',
            references: 'member.id',
        });
        expect(of('member').referencedBy).toEqual(['biz_order']);
    });

    it('按字段名推断没有画出的关系，并标明推断', () => {
        expect(of('order_item').relations).toEqual([
            {
                field: 'order_id',
                references: 'biz_order.order_id',
                inferred: true,
            },
        ]);
        expect(of('auth_role').relations).toEqual([
            {
                field: 'parent_id',
                references: 'auth_role.role_id',
                inferred: true,
            },
        ]);
        expect(of('biz_order').referencedBy).toEqual(['order_item']);
        // 已经画出的关系不再重复推断
        expect(of('biz_order').relations).toHaveLength(1);
    });

    it('类型大类不一致时不推断', () => {
        const a = table('account', [pk('id')]);
        const b = table('ledger', [pk('id'), field('account_id', 'varchar')]);
        const m = buildStructureMap(diagram([a, b]));
        expect(m.find((t) => t.key === 'ledger')!.relations).toEqual([]);
    });

    it('按去掉前缀、复数后的表名推断', () => {
        const users = table('t_users', [pk('id')]);
        const log = table('login_log', [pk('id'), field('user_id', 'bigint')]);
        const m = buildStructureMap(diagram([users, log]));
        expect(m.find((t) => t.key === 'login_log')!.relations).toEqual([
            { field: 'user_id', references: 't_users.id', inferred: true },
        ]);
    });

    it('只有结构变了指纹才变，位置和颜色不影响', () => {
        const before = buildStructureMap(diagram([member]))[0].fingerprint;
        const moved = buildStructureMap(
            diagram([{ ...member, x: 300, color: '#fff' }])
        )[0].fingerprint;
        expect(moved).toBe(before);
        const renamed = buildStructureMap(
            diagram([
                {
                    ...member,
                    fields: member.fields.map((f) =>
                        f.name === 'name' ? { ...f, comments: '会员昵称' } : f
                    ),
                },
            ])
        )[0].fingerprint;
        expect(renamed).not.toBe(before);
    });

    it('带模式的表用 schema.table 作为名字', () => {
        const t = table('member', [pk('id')], { schema: 'crm' });
        expect(buildStructureMap(diagram([t]))[0].key).toBe('crm.member');
    });
});
