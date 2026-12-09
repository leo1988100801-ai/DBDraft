import { describe, it, expect } from 'vitest';
import { exportBaseSQL } from '../export-sql-script';
import { DatabaseType } from '@/lib/domain/database-type';
import type { Diagram } from '@/lib/domain/diagram';
import type { DBTable } from '@/lib/domain/db-table';
import type { DBField } from '@/lib/domain/db-field';
import type { DBIndex } from '@/lib/domain/db-index';

describe('PostgreSQL index comments', () => {
    const now = Date.now();
    const id: DBField = {
        id: 'f-id',
        name: 'id',
        type: { id: 'bigint', name: 'bigint' },
        primaryKey: true,
        nullable: false,
        unique: false,
        createdAt: now,
    };
    const email: DBField = {
        id: 'f-email',
        name: 'email',
        type: { id: 'text', name: 'text' },
        primaryKey: false,
        nullable: true,
        unique: false,
        createdAt: now,
    };
    const index = (overrides: Partial<DBIndex>): DBIndex => ({
        id: 'i',
        name: 'idx',
        unique: false,
        fieldIds: [],
        createdAt: now,
        ...overrides,
    });
    const exportWith = (indexes: DBIndex[]) => {
        const table = {
            id: 't',
            name: 'users',
            schema: 'public',
            fields: [id, email],
            indexes,
            createdAt: now,
            x: 0,
            y: 0,
            width: 200,
        } as DBTable;
        const diagram = {
            id: 'd',
            name: 'd',
            databaseType: DatabaseType.POSTGRESQL,
            tables: [table],
            relationships: [],
            createdAt: new Date(now),
            updatedAt: new Date(now),
        } as Diagram;
        return exportBaseSQL({
            diagram,
            targetDatabaseType: DatabaseType.POSTGRESQL,
        });
    };

    it('comments on indexes that are created', () => {
        const sql = exportWith([
            index({
                id: 'i-email',
                name: 'email',
                fieldIds: ['f-email'],
                comments: '按邮箱查询',
            }),
        ]);
        expect(sql).toContain('CREATE INDEX "users_email"');
        expect(sql).toContain(
            `COMMENT ON INDEX "users_email" IS '按邮箱查询';`
        );
    });

    it('skips comments on indexes that are not created', () => {
        const sql = exportWith([
            index({ id: 'i-empty', name: 'empty', comments: '还没选字段' }),
            index({
                id: 'i-pk',
                name: 'pk',
                fieldIds: ['f-id'],
                isPrimaryKey: true,
                comments: '主键',
            }),
        ]);
        expect(sql).not.toContain('COMMENT ON INDEX');
    });
});
