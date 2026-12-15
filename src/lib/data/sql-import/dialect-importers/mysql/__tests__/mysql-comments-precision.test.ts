import { describe, expect, it } from 'vitest';
import { sqlImportToDiagram } from '../../../index';
import {
    columnCommentFromSQL,
    getTypeArgs,
    tableCommentFromSQL,
    unquoteMySQLString,
} from '../mysql-common';
import { DatabaseType } from '@/lib/domain/database-type';

const sql = `
CREATE TABLE \`member\` (
  \`id\` bigint NOT NULL AUTO_INCREMENT COMMENT '会员编号',
  \`name\` varchar(64) NOT NULL COMMENT '姓名（含''昵称''）',
  \`created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='会员';

CREATE TABLE \`member_order\` (
  \`id\` bigint NOT NULL AUTO_INCREMENT,
  \`amount\` decimal(12,2) NOT NULL COMMENT '金额',
  \`rate\` numeric(8,4),
  \`qty\` decimal(10),
  \`code\` char(6),
  PRIMARY KEY (\`id\`)
) ENGINE=InnoDB COMMENT 'it\\'s 订单';
`;

describe('MySQL import keeps comments and precision', () => {
    it('imports table and column comments and decimal precision', async () => {
        const diagram = await sqlImportToDiagram({
            sqlContent: sql,
            sourceDatabaseType: DatabaseType.MYSQL,
            targetDatabaseType: DatabaseType.MYSQL,
        });
        const member = diagram.tables?.find((t) => t.name === 'member');
        const order = diagram.tables?.find((t) => t.name === 'member_order');
        const field = (table: typeof member, name: string) =>
            table?.fields.find((f) => f.name === name);

        expect(member?.comments).toBe('会员');
        expect(field(member, 'id')?.comments).toBe('会员编号');
        expect(field(member, 'name')?.comments).toBe("姓名（含'昵称'）");
        expect(field(member, 'name')?.characterMaximumLength).toBe('64');
        expect(field(member, 'created_at')?.comments).toBeUndefined();

        expect(order?.comments).toBe("it's 订单");
        expect(field(order, 'amount')).toMatchObject({
            precision: 12,
            scale: 2,
            comments: '金额',
        });
        expect(field(order, 'rate')).toMatchObject({ precision: 8, scale: 4 });
        expect(field(order, 'qty')?.precision).toBe(10);
        expect(field(order, 'code')?.characterMaximumLength).toBe('6');
    });

    it('reads precision from the parser shape', () => {
        expect(
            getTypeArgs({ dataType: 'DECIMAL', length: 12, scale: 2 })
        ).toEqual({ precision: 12, scale: 2 });
        expect(getTypeArgs({ dataType: 'DECIMAL', length: 10 })).toEqual({
            precision: 10,
        });
        expect(getTypeArgs({ dataType: 'VARCHAR', length: 64 })).toEqual({
            length: 64,
        });
        expect(
            getTypeArgs({ dataType: 'NUMERIC', precision: 8, scale: 4 })
        ).toEqual({ precision: 8, scale: 4 });
    });

    it('reads comments with the regex fallback', () => {
        expect(
            columnCommentFromSQL("varchar(20) NOT NULL COMMENT 'a''b\\\\c'")
        ).toBe("a'b\\c");
        expect(columnCommentFromSQL('int NOT NULL')).toBeUndefined();
        expect(
            tableCommentFromSQL(
                "CREATE TABLE t (a int COMMENT 'x') ENGINE=InnoDB COMMENT='表注释';"
            )
        ).toBe('表注释');
        expect(
            tableCommentFromSQL("CREATE TABLE t (a int COMMENT 'x');")
        ).toBeUndefined();
        expect(unquoteMySQLString("'line\\nbreak'")).toBe('line\nbreak');
    });
});
