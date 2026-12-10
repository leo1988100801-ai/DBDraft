import { describe, expect, it } from 'vitest';
import { DatabaseType } from '@/lib/domain/database-type';
import type { QueryCell, QueryColumn } from '@/lib/desktop/desktop-bridge';
import {
    cellDetail,
    cellPreview,
    estimateWidths,
    filteredIndexes,
    sortedIndexes,
    toMarkdown,
    toTsv,
} from '@/lib/desktop/query/result-format';
import {
    browseSql,
    checkBrowseSql,
    orderClause,
    parseOrder,
} from '@/lib/desktop/query/table-browse';

const columns: QueryColumn[] = [
    { name: 'id', kind: 'number' },
    { name: '名称', kind: 'text' },
    { name: 'extra', kind: 'json' },
];
const rows: QueryCell[][] = [
    ['10', 'b', { a: 1 }],
    ['9', null, null],
    ['100', 'a\tb', '[1,2]'],
    ['9007199254740993', '换行\n文字', 'x|y'],
];

describe('结果网格的数据处理', () => {
    it('数字列按数值排序，大整数也正确，NULL 总在最后', () => {
        const all = rows.map((_, i) => i);
        expect(sortedIndexes(rows, all, 0, 'asc', 'number')).toEqual([
            1, 0, 2, 3,
        ]);
        expect(sortedIndexes(rows, all, 0, 'desc', 'number')).toEqual([
            3, 2, 0, 1,
        ]);
        // 文字按中文习惯排序（汉字按拼音，排在字母前面）。
        expect(sortedIndexes(rows, all, 1, 'asc', 'text')).toEqual([
            3, 2, 0, 1,
        ]);
        expect(sortedIndexes(rows, all, 1, 'desc', 'text')).toEqual([
            0, 2, 3, 1,
        ]);
    });

    it('筛选：任一列包含关键字，输入 NULL 找空值', () => {
        expect(filteredIndexes(rows, '')).toEqual([0, 1, 2, 3]);
        expect(filteredIndexes(rows, 'B')).toEqual([0, 2]);
        expect(filteredIndexes(rows, '"a":1')).toEqual([0]);
        expect(filteredIndexes(rows, 'null')).toEqual([1]);
    });

    it('复制为 TSV：带制表符、换行或以引号开头的值加引号，NULL 为空', () => {
        expect(toTsv([columns[0]], [['"引号"开头']], { header: false })).toBe(
            '"""引号""开头"'
        );
        expect(toTsv(columns, rows.slice(1, 4))).toBe(
            [
                'id\t名称\textra',
                '9\t\t',
                '100\t"a\tb"\t[1,2]',
                '9007199254740993\t"换行\n文字"\tx|y',
            ].join('\n')
        );
        expect(toTsv(columns, [rows[0]], { header: false })).toBe(
            '10\tb\t{"a":1}'
        );
    });

    it('复制为 Markdown：竖线转义，换行变 <br>，数字列右对齐', () => {
        expect(toMarkdown(columns, [rows[1], rows[3]])).toBe(
            [
                '| id | 名称 | extra |',
                '| ---: | --- | --- |',
                '| 9 | NULL | NULL |',
                '| 9007199254740993 | 换行<br>文字 | x\\|y |',
            ].join('\n')
        );
    });

    it('单元格预览去掉换行，展开时 JSON 缩进显示', () => {
        expect(cellPreview('a\nb')).toBe('a b');
        expect(cellPreview('x'.repeat(400))).toHaveLength(301);
        expect(cellDetail({ a: 1 })).toEqual({
            text: '{\n  "a": 1\n}',
            json: true,
        });
        expect(cellDetail('[1,2]', 'text').json).toBe(true);
        expect(cellDetail('{不是 JSON', 'json')).toEqual({
            text: '{不是 JSON',
            json: false,
        });
        expect(cellDetail(null).text).toBe('NULL');
    });

    it('列宽按内容估算并有上下限', () => {
        const widths = estimateWidths(columns, [['1', '长'.repeat(200), null]]);
        expect(widths[0]).toBe(60);
        expect(widths[1]).toBe(360);
        expect(widths[2]).toBeGreaterThanOrEqual(60);
    });
});

describe('表数据浏览', () => {
    const PG = DatabaseType.POSTGRESQL;
    const CH = DatabaseType.CLICKHOUSE;

    it('拼出查询，每个子句一行', () => {
        expect(
            browseSql(
                PG,
                { schema: 'public', name: 'users' },
                'app',
                'id > 1',
                'id DESC'
            )
        ).toBe('SELECT * FROM users\nWHERE id > 1\nORDER BY id DESC');
        expect(
            browseSql(CH, { database: 'logs', name: 'Events' }, 'default')
        ).toBe('SELECT * FROM logs.Events');
        expect(
            browseSql(PG, { schema: 'Sales', name: 'Order' }, 'app', '  ')
        ).toBe('SELECT * FROM "Sales"."Order"');
    });

    it('条件里写多条语句时拒绝，注释不会吞掉后面的子句', () => {
        const injected = browseSql(
            PG,
            { name: 't' },
            undefined,
            '1=1; delete from t'
        );
        expect(checkBrowseSql(PG, injected)).toBe('条件里不能用分号写多条语句');
        const commented = browseSql(
            PG,
            { name: 't' },
            undefined,
            '1=1 -- 说明',
            'id'
        );
        expect(checkBrowseSql(PG, commented)).toBeUndefined();
        expect(commented.split('\n')[2]).toBe('ORDER BY id');
    });

    it('点列头排序和解析回列名', () => {
        expect(orderClause(PG, 'Name', 'desc')).toBe('"Name" DESC');
        expect(parseOrder(PG, '"Name" DESC', ['id', 'Name'])).toEqual({
            column: 'Name',
            direction: 'desc',
        });
        expect(parseOrder(PG, 'id', ['id'])).toEqual({
            column: 'id',
            direction: 'asc',
        });
        expect(parseOrder(PG, 'id DESC, name', ['id', 'name'])).toBeUndefined();
    });
});
