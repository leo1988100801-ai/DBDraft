import type { Diagram } from '@/lib/domain/diagram';
import type { DBTable } from '@/lib/domain/db-table';
import type { DBRelationship } from '@/lib/domain/db-relationship';
import { schemaNameToDomainSchemaName } from '@/lib/domain/db-schema';

// 从对象树把一张表导入关系图：只新增这张表；它和关系图里已有表之间的外键关系一并加上，
// 关系两端的表和字段换成关系图里已有的。

const sameName = (
    a: { schema?: string | null; name: string },
    b: { schema?: string | null; name: string }
) => {
    if (a.name !== b.name) return false;
    const sa = schemaNameToDomainSchemaName(a.schema);
    const sb = schemaNameToDomainSchemaName(b.schema);
    // 关系图里没写模式的表（如 MySQL、ClickHouse 项目）只按表名比较。
    return !sa || !sb || sa === sb;
};

export const findTable = (
    tables: DBTable[],
    target: { schema?: string | null; name: string }
) => tables.find((t) => sameName(t, target));

export interface MergedTable {
    table: DBTable;
    relationships: DBRelationship[];
}

export const mergeImportedTable = ({
    imported,
    target,
    existingTables,
    existingRelationships,
}: {
    /** 从数据库读出的结构，含目标表和它外键关联的表 */
    imported: Diagram;
    target: { schema?: string | null; name: string };
    existingTables: DBTable[];
    existingRelationships: DBRelationship[];
}): MergedTable | null => {
    const table = findTable(imported.tables ?? [], target);
    if (!table) return null;

    // 导入结构里的表编号 → 关系图里的表；目标表就是它自己。
    const tableMap = new Map<string, DBTable>();
    for (const t of imported.tables ?? []) {
        if (t.id === table.id) {
            tableMap.set(t.id, t);
            continue;
        }
        const existing = findTable(existingTables, t);
        if (existing) tableMap.set(t.id, existing);
    }
    const importedTables = new Map(
        (imported.tables ?? []).map((t) => [t.id, t])
    );
    const fieldIn = (
        importedTableId: string,
        fieldId: string
    ): string | undefined => {
        const mapped = tableMap.get(importedTableId);
        if (!mapped) return undefined;
        if (mapped.id === importedTableId) return fieldId;
        const name = importedTables
            .get(importedTableId)
            ?.fields.find((f) => f.id === fieldId)?.name;
        return mapped.fields.find((f) => f.name === name)?.id;
    };

    const duplicate = (r: DBRelationship) =>
        existingRelationships.some(
            (e) =>
                e.sourceTableId === r.sourceTableId &&
                e.targetTableId === r.targetTableId &&
                e.sourceFieldId === r.sourceFieldId &&
                e.targetFieldId === r.targetFieldId
        );

    const relationships: DBRelationship[] = [];
    for (const r of imported.relationships ?? []) {
        if (r.sourceTableId !== table.id && r.targetTableId !== table.id) {
            continue;
        }
        const source = tableMap.get(r.sourceTableId);
        const target = tableMap.get(r.targetTableId);
        const sourceFieldId = fieldIn(r.sourceTableId, r.sourceFieldId);
        const targetFieldId = fieldIn(r.targetTableId, r.targetFieldId);
        if (!source || !target || !sourceFieldId || !targetFieldId) continue;
        const merged = {
            ...r,
            sourceTableId: source.id,
            targetTableId: target.id,
            sourceFieldId,
            targetFieldId,
        };
        if (!duplicate(merged)) relationships.push(merged);
    }
    return { table, relationships };
};
