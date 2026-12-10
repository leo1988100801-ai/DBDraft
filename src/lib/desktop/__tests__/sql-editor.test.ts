import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { DatabaseType } from '@/lib/domain/database-type';
import {
    statementAt,
    statementRanges,
} from '@/lib/desktop/query/sql-statements';
import {
    FormatError,
    formatSql,
    sqlFingerprint,
} from '@/lib/desktop/query/sql-format';
import {
    qualifierBefore,
    referencedTables,
} from '@/lib/desktop/query/sql-completion';

const require = createRequire(import.meta.url);
const { splitStatements } = require('../../../../electron/db/sql-split.cjs');
const { errorOffset } = require('../../../../electron/db/query.cjs');

const PG = DatabaseType.POSTGRESQL;
const MY = DatabaseType.MYSQL;
const CH = DatabaseType.CLICKHOUSE;

describe('语句拆分（编辑器）', () => {
    const scripts: [DatabaseType, string][] = [
        [PG, 'select 1;\n\nselect 2;  -- 注释; 不拆\nselect 3'],
        [PG, 'select \'a;b\'; select $$x;y$$; select "c;d"'],
        [
            PG,
            'create function f() returns int as $body$ begin return 1; end $body$ language plpgsql; select 1',
        ],
        [PG, '/* a; /* 嵌套; */ b; */ select 1; ; ;select 2'],
        [MY, "select `a;b`, 'x\\';y' from t # 注释;\n; select 2"],
        [CH, "select 1 format JSON;\nselect '\\';'"],
    ];

    it.each(scripts)('与主进程的拆分结果一致：%s', (type, sql) => {
        const ranges = statementRanges(sql, type);
        expect(ranges.map((r) => r.text)).toEqual(splitStatements(sql, type));
        for (const r of ranges) expect(sql.slice(r.start, r.end)).toBe(r.text);
    });

    it('按光标位置找当前语句', () => {
        const sql = 'select 1;\nselect 2;  \n\n\nselect 3';
        const ranges = statementRanges(sql, PG);
        const at = (offset: number) => statementAt(sql, ranges, offset)?.text;
        expect(at(0)).toBe('select 1');
        expect(at(sql.indexOf('2'))).toBe('select 2');
        // 分号后面、同一行：仍是这一条
        expect(at(sql.indexOf('2') + 3)).toBe('select 2');
        // 中间的空行：取下一条
        expect(at(sql.indexOf('\n\n') + 1)).toBe('select 3');
        // 最后一条后面
        expect(at(sql.length)).toBe('select 3');
        expect(statementAt('', [], 0)).toBeUndefined();
    });
});

describe('格式化', () => {
    it('PostgreSQL：关键字大写，$1 参数和类型转换保留', () => {
        const out = formatSql(
            "select a::text, $1 from t where x=$2 and y ilike 'a%'",
            PG
        );
        expect(out).toContain('SELECT');
        expect(out).toContain('$1');
        expect(out).toContain('x = $2');
        expect(out).toContain('a::text');
    });

    it('ClickHouse：不改大小写，参数和设置保留', () => {
        const sql =
            'select count() from t final prewhere a={p:UInt32} settings max_threads=2';
        const out = formatSql(sql, CH);
        expect(out).toContain('select');
        expect(out).toContain('{p:UInt32}');
        expect(sqlFingerprint(out, CH)).toBe(sqlFingerprint(sql, CH));
    });

    it('比较格式化前后内容：只保留会连在一起的空白，大小写不敏感的方言忽略大小写', () => {
        expect(sqlFingerprint("SELECT  'A b'", PG)).toBe("select'A b'");
        expect(sqlFingerprint('SELECT\n  A', CH)).toBe('SELECT A');
        expect(sqlFingerprint('x = 1', PG)).toBe(sqlFingerprint('x=1', PG));
        expect(sqlFingerprint('l. from t', PG)).not.toBe(
            sqlFingerprint('l.from t', PG)
        );
    });

    it('会把前后连在一起的格式化结果被拒绝', () => {
        expect(() => formatSql('select l. from biz_log l', CH)).toThrow(
            FormatError
        );
    });

    it('无法解析时报错，不改原文', () => {
        expect(() => formatSql("select 'abc", PG)).toThrow(FormatError);
    });
});

describe('补全的上下文', () => {
    it('找出语句里的表和别名', () => {
        const refs = referencedTables(
            `select * from public.users u join "Order" as o on o.uid = u.id where x in (select 1 from t2) and s = 'from fake'`
        );
        expect(refs).toEqual([
            { parts: ['public', 'users'], alias: 'u' },
            { parts: ['Order'], alias: 'o' },
            { parts: ['t2'] },
        ]);
        expect(referencedTables('select * from users u, logs l')).toEqual([
            { parts: ['users'], alias: 'u' },
            { parts: ['logs'], alias: 'l' },
        ]);
        expect(referencedTables('select * from t where a = 1')).toEqual([
            { parts: ['t'] },
        ]);
        expect(referencedTables('select * from `db`.`t` final')).toEqual([
            { parts: ['db', 't'] },
        ]);
    });

    it('光标前的限定名', () => {
        expect(qualifierBefore('select u.')).toEqual(['u']);
        expect(qualifierBefore('select u.na')).toEqual(['u']);
        expect(qualifierBefore('select * from public.')).toEqual(['public']);
        expect(qualifierBefore('select * from "My Schema".t.')).toEqual([
            'My Schema',
            't',
        ]);
        expect(qualifierBefore('select na')).toEqual([]);
    });
});

describe('出错位置', () => {
    it('PostgreSQL 用错误里的 position', () => {
        expect(
            errorOffset({ position: '8', message: 'x' }, 'select * form t')
        ).toBe(7);
    });

    it('ClickHouse 从消息里取 position', () => {
        const message =
            "Code: 62. DB::Exception: Syntax error: failed at position 10 ('form') (line 1, col 10): form t.";
        expect(errorOffset({ message }, 'select * form t')).toBe(9);
    });

    it('MySQL 按 near 的内容和行号定位', () => {
        const statement = 'select 1;\nselect *\nform t';
        const message =
            "You have an error in your SQL syntax; check the manual that corresponds to your MySQL server version for the right syntax to use near 'form t' at line 3";
        expect(errorOffset({ message }, statement)).toBe(
            statement.indexOf('form')
        );
    });

    it('没有位置信息时为空', () => {
        expect(
            errorOffset({ message: '连接被拒绝' }, 'select 1')
        ).toBeUndefined();
    });
});
