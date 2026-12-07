import { describe, expect, it } from 'vitest';
import { DatabaseType } from '@/lib/domain/database-type';
import type { Diagram } from '@/lib/domain/diagram';
import type { DBField } from '@/lib/domain/db-field';
import type { DBTable } from '@/lib/domain/db-table';
import {
    applyDatabaseToDiagram,
    buildAlignedDiagram,
    compareSchemas,
    generateMigrationSQL,
    generateMigrationStatements,
    listFieldDiffRows,
    listTableDiffRows,
} from '../schema-compare';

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
    schema: 'public',
    x: 0,
    y: 0,
    fields,
    indexes: [],
    color: '#ccc',
    isView: false,
    createdAt: 0,
    ...extra,
});

const diagram = (id: string, tables: DBTable[]): Diagram => ({
    id,
    name: id,
    databaseType: DatabaseType.POSTGRESQL,
    tables,
    relationships: [],
    createdAt: new Date(0),
    updatedAt: new Date(0),
});

const design = diagram('design', [
    table('d1', 'orders', [
        field('d1a', 'id', 'bigint', { primaryKey: true, nullable: false }),
        field('d1b', 'amount', 'numeric', { comments: '金额' }),
        field('d1c', 'remark', 'text'),
    ]),
    table('d2', 'users', [field('d2a', 'id', 'bigint', { primaryKey: true })]),
    table('d3', 'only_model', [field('d3a', 'id', 'bigint')]),
]);

const db = diagram('db', [
    table('b1', 'orders', [
        field('b1a', 'id', 'bigint', { primaryKey: true, nullable: false }),
        field('b1b', 'amount', 'numeric', { comments: '订单金额' }),
        field('b1d', 'status', 'int'),
    ]),
    table('b2', 'users', [field('b2a', 'id', 'bigint', { primaryKey: true })]),
    table('b4', 'only_db', [field('b4a', 'id', 'bigint')]),
]);

describe('listTableDiffRows', () => {
    it('lists every table with its status and counts', () => {
        const rows = listTableDiffRows(compareSchemas({ design, db }));
        const byName = Object.fromEntries(rows.map((r) => [r.label, r]));
        expect(byName['public.orders']).toMatchObject({
            key: 'pair:d1',
            status: 'changed',
            fieldsDesignOnly: 1,
            fieldsDbOnly: 1,
            fieldsChanged: 1,
        });
        expect(byName['public.users'].status).toBe('same');
        expect(byName['public.only_model']).toMatchObject({
            key: 'design:d3',
            status: 'designOnly',
        });
        expect(byName['public.only_db']).toMatchObject({
            key: 'db:b4',
            status: 'dbOnly',
        });
    });

    it('ignores comment differences when asked', () => {
        const rows = listTableDiffRows(
            compareSchemas({ design, db, ignoreComments: true })
        );
        const orders = rows.find((r) => r.key === 'pair:d1');
        expect(orders?.fieldsChanged).toBe(0);
    });

    it('matches names case-insensitively when asked', () => {
        const upper = diagram('db', [
            table('b2', 'USERS', [
                field('b2a', 'ID', 'bigint', { primaryKey: true }),
            ]),
        ]);
        const usersDesign = diagram('design', [design.tables![1]]);
        expect(
            listTableDiffRows(
                compareSchemas({ design: usersDesign, db: upper })
            ).length
        ).toBe(2);
        const rows = listTableDiffRows(
            compareSchemas({ design: usersDesign, db: upper, ignoreCase: true })
        );
        expect(rows).toHaveLength(1);
        expect(rows[0].status).toBe('same');
    });
});

describe('per-table sync', () => {
    it('keys statements by table row', () => {
        const comparison = compareSchemas({ design, db });
        const statements = generateMigrationStatements(comparison);
        expect(statements.every((s) => s.key)).toBe(true);
        const ordersSql = generateMigrationSQL(comparison, {
            keys: new Set(['pair:d1']),
        });
        expect(ordersSql).toContain('"remark"');
        expect(ordersSql).not.toContain('only_model');
        expect(statements.find((s) => s.key === 'db:b4')?.executable).toBe(
            false
        );
    });

    it('applies a single table from the database to the model', () => {
        const comparison = compareSchemas({ design, db });
        const next = applyDatabaseToDiagram(
            comparison,
            buildAlignedDiagram(comparison),
            new Set(['pair:d1', 'db:b4'])
        );
        const orders = next.tables!.find((t) => t.id === 'd1')!;
        expect(orders.fields.map((f) => f.name)).toEqual([
            'id',
            'amount',
            'status',
        ]);
        expect(next.tables!.some((t) => t.name === 'only_db')).toBe(true);
        expect(next.tables!.some((t) => t.name === 'only_model')).toBe(true);
        const after = listTableDiffRows(compareSchemas({ design: next, db }));
        expect(
            after.filter((r) => r.status !== 'same').map((r) => r.label)
        ).toEqual(['public.only_model']);
    });

    it('flags risky statements', () => {
        const risky = (
            databaseType: DatabaseType,
            from: DBField[],
            to: DBField[]
        ) => {
            const pick = (d: Diagram) => ({ ...d, databaseType });
            const statements = generateMigrationStatements(
                compareSchemas({
                    design: pick(diagram('design', [table('t', 'logs', to)])),
                    db: pick(diagram('db', [table('t', 'logs', from)])),
                })
            );
            return statements.flatMap((s) =>
                (s.risks ?? []).map((r) => `${r.level}:${r.text}`)
            );
        };
        const id = field('a', 'id', 'bigint', { primaryKey: true });

        const shrink = risky(
            DatabaseType.MYSQL,
            [
                id,
                field('b', 'name', 'varchar', { characterMaximumLength: '64' }),
            ],
            [
                id,
                field('b', 'name', 'varchar', { characterMaximumLength: '32' }),
            ]
        );
        expect(
            shrink.some((r) => r.startsWith('high:长度从 64 缩短到 32'))
        ).toBe(true);

        const widen = risky(
            DatabaseType.MYSQL,
            [
                id,
                field('b', 'name', 'varchar', { characterMaximumLength: '32' }),
            ],
            [
                id,
                field('b', 'name', 'varchar', { characterMaximumLength: '60' }),
            ]
        );
        expect(widen).toEqual([]);

        const notNull = risky(
            DatabaseType.POSTGRESQL,
            [id, field('b', 'code', 'text')],
            [id, field('b', 'code', 'text', { nullable: false })]
        );
        expect(notNull).toEqual([
            'high:改为 NOT NULL：已有 NULL 值时会执行失败',
        ]);

        const dropped = risky(
            DatabaseType.POSTGRESQL,
            [id, field('b', 'legacy', 'text')],
            [id]
        );
        expect(dropped).toEqual(['high:删除字段：这一列的数据会永久丢失']);

        const intShrink = risky(
            DatabaseType.MYSQL,
            [id, field('b', 'qty', 'bigint')],
            [id, field('b', 'qty', 'int')]
        );
        expect(intShrink[0]).toMatch(/^high:整数范围变小/);

        const intWiden = risky(
            DatabaseType.POSTGRESQL,
            [id, field('b', 'qty', 'int')],
            [id, field('b', 'qty', 'bigint')]
        );
        expect(intWiden).toEqual([
            'medium:PostgreSQL 修改类型会重写整张表，期间加排他锁，读写都会被阻塞',
        ]);

        const pgWiden = risky(
            DatabaseType.POSTGRESQL,
            [
                id,
                field('b', 'name', 'varchar', {
                    characterMaximumLength: '200',
                }),
                field('c', 'memo', 'varchar', {
                    characterMaximumLength: '200',
                }),
            ],
            [
                id,
                field('b', 'name', 'varchar', {
                    characterMaximumLength: '500',
                }),
                field('c', 'memo', 'text'),
            ]
        );
        expect(pgWiden).toEqual([]);

        const mysqlPrefix = risky(
            DatabaseType.MYSQL,
            [
                id,
                field('b', 'name', 'varchar', { characterMaximumLength: '32' }),
            ],
            [
                id,
                field('b', 'name', 'varchar', {
                    characterMaximumLength: '128',
                }),
            ]
        );
        expect(mysqlPrefix).toEqual([
            'medium:MySQL 修改字段类型通常要复制整张表，大表执行期间会阻塞写入',
        ]);
    });

    it('lines up fields of both sides', () => {
        const rows = listTableDiffRows(compareSchemas({ design, db }));
        const fields = listFieldDiffRows(
            rows.find((r) => r.key === 'pair:d1')!
        );
        expect(
            fields.map((f) => [f.name, !!f.design, !!f.db, f.changes])
        ).toEqual([
            ['id', true, true, []],
            ['amount', true, true, ['comments']],
            ['remark', true, false, []],
            ['status', false, true, []],
        ]);
    });
});
