import { describe, expect, it } from 'vitest';
import { isSqlBlock } from '../sql-block';

describe('AI 回复里的 SQL 代码块', () => {
    it('标了 SQL 类语言的代码块', () => {
        expect(isSqlBlock('language-sql', 'x')).toBe(true);
        expect(isSqlBlock('language-postgresql', 'x')).toBe(true);
        expect(isSqlBlock('language-ClickHouse', 'x')).toBe(true);
    });

    it('标了其他语言的不算，即使内容像 SQL', () => {
        expect(isSqlBlock('language-json', 'select 1')).toBe(false);
        expect(isSqlBlock('language-dbml', 'Table t {}')).toBe(false);
    });

    it('没标语言时按开头的关键字判断', () => {
        expect(isSqlBlock(undefined, '  CREATE INDEX i ON t (a);')).toBe(true);
        expect(
            isSqlBlock(undefined, 'with x as (select 1) select * from x')
        ).toBe(true);
        expect(isSqlBlock(undefined, 'npm install')).toBe(false);
        expect(isSqlBlock(undefined, 'selection')).toBe(false);
    });
});
