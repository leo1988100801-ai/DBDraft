import { describe, it, expect } from 'vitest';
import { exportBaseSQL } from '../export-sql-script';
import { DatabaseType } from '@/lib/domain/database-type';
import type { Diagram } from '@/lib/domain/diagram';
import type { DBTable } from '@/lib/domain/db-table';
import type { DBField } from '@/lib/domain/db-field';

describe('PostgreSQL 导出默认值', () => {
    const now = Date.now();
    const field = (name: string, type: string, def: string): DBField => ({
        id: `f-${name}`,
        name,
        type: { id: type, name: type },
        primaryKey: false,
        nullable: true,
        unique: false,
        default: def,
        createdAt: now,
    });
    const exportFields = (fields: DBField[]) => {
        const table = {
            id: 't',
            name: 'auth_role',
            schema: 'public',
            fields,
            indexes: [],
            createdAt: now,
            x: 0,
            y: 0,
            width: 200,
            color: '#8eb7ff',
            isView: false,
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

    it('带类型转换的默认值原样输出，不加引号', () => {
        const sql = exportFields([
            field('role_name', 'varchar', 'NULL::character varying'),
            field('status', 'text', "'active'::text"),
            field('tags', 'text[]', "'{}'::text[]"),
        ]);
        expect(sql).toContain('DEFAULT NULL::character varying');
        expect(sql).toContain("DEFAULT 'active'::text");
        expect(sql).toContain("DEFAULT '{}'::text[]");
        expect(sql).not.toContain("'NULL::character varying'");
    });

    it('普通文本默认值仍然加引号', () => {
        const sql = exportFields([field('remark', 'varchar', "it's")]);
        expect(sql).toContain("DEFAULT 'it''s'");
    });
});
