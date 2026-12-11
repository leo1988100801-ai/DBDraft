import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';

const require = createRequire(import.meta.url);
const formats = require('../../../../electron/db/export/formats.cjs');
const { excelDate } = require('../../../../electron/db/export/xlsx.cjs');
const {
    createExportWriter,
    partPath,
} = require('../../../../electron/db/export/writer.cjs');

const columns = [
    { name: 'id', kind: 'number' },
    { name: '名称', kind: 'text' },
    { name: 'amount', kind: 'number' },
    { name: 'created', kind: 'time' },
    { name: 'flag', kind: 'bool' },
    { name: 'data', kind: 'json' },
    { name: 'raw', kind: 'binary' },
];
const rows = [
    [
        1,
        '逗号,引号"换行\n',
        '12.50',
        '2026-12-09 10:20:30',
        true,
        { a: 1 },
        new Uint8Array([0xde, 0xad]),
    ],
    [
        '12345678901234567890',
        '',
        null,
        '2026-12-09 10:20:30+08',
        false,
        '[1,2]',
        null,
    ],
];

let dir: string;
beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbdraft-export-'));
});
afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

const exportTo = async (
    name: string,
    format: string,
    options: object = {},
    data: unknown[][] = rows,
    databaseType = 'postgresql'
) => {
    const file = path.join(dir, name);
    const writer = await createExportWriter({
        file,
        format,
        columns,
        databaseType,
        options,
    });
    await writer.write(data);
    const summary = await writer.finish();
    return { file, summary };
};

describe('导出：值的写法', () => {
    it('CSV 区分空值和空字符串，含分隔符、引号、换行的值加引号', () => {
        expect(formats.csvCell(null)).toBe('');
        expect(formats.csvCell('')).toBe('""');
        expect(formats.csvCell('a,b')).toBe('"a,b"');
        expect(formats.csvCell('他说"好"')).toBe('"他说""好"""');
        expect(formats.csvCell('a\nb')).toBe('"a\nb"');
        expect(formats.csvCell(null, { nullText: 'NULL' })).toBe('NULL');
        expect(formats.csvCell('NULL', { nullText: 'NULL' })).toBe('"NULL"');
        expect(formats.csvCell('a;b', { delimiter: ';' })).toBe('"a;b"');
        expect(formats.csvCell({ a: [1, 2] })).toBe('"{""a"":[1,2]}"');
        expect(formats.csvCell(new Uint8Array([1, 255]))).toBe('0x01ff');
    });

    it('JSON 里精度够的数字写数字，否则写文字', () => {
        expect(formats.jsonValue('12.50', 'number')).toBe(12.5);
        expect(formats.jsonValue('123456789012345', 'number')).toBe(
            123456789012345
        );
        expect(formats.jsonValue('12345678901234567890', 'number')).toBe(
            '12345678901234567890'
        );
        expect(formats.jsonValue('0.000000000000000001', 'number')).toBe(1e-18);
        expect(formats.jsonValue('12', 'text')).toBe('12');
        expect(formats.jsonValue('{"a":1}', 'json')).toEqual({ a: 1 });
        expect(formats.jsonValue('不是 JSON', 'json')).toBe('不是 JSON');
        expect(formats.jsonValue(null, 'number')).toBeNull();
        expect(formats.jsonValue(Number.NaN, 'number')).toBe(Number.NaN);
    });

    it('JSON 的键遇到重名的列加序号', () => {
        expect(
            formats.uniqueNames([{ name: 'id' }, { name: 'id' }, { name: 'x' }])
        ).toEqual(['id', 'id_2', 'x']);
    });

    it('Markdown 转义竖线和反斜杠，换行变成 <br>', () => {
        expect(formats.markdownCell('a|b\\c\nd')).toBe('a\\|b\\\\c<br>d');
        expect(formats.markdownCell(null)).toBe('NULL');
    });

    it('INSERT 里的值按各数据库的写法', () => {
        const lit = (v: unknown, kind: string | undefined, type: string) =>
            formats.sqlLiteral(v, kind, type);
        expect(lit("it's \\", 'text', 'postgresql')).toBe("'it''s \\'");
        expect(lit("it's \\", 'text', 'mysql')).toBe("'it\\'s \\\\'");
        expect(lit("it's", 'text', 'clickhouse')).toBe("'it\\'s'");
        // 换行写成转义，文件换行符被统一后内容不变。
        expect(lit("a\r\nb'\\", 'text', 'postgresql')).toBe(
            "E'a\\r\\nb''\\\\'"
        );
        expect(lit('a\r\nb', 'text', 'cockroachdb')).toBe("E'a\\r\\nb'");
        expect(lit('a\r\nb', 'text', 'mysql')).toBe("'a\\r\\nb'");
        expect(lit('a\nb', 'text', 'clickhouse')).toBe("'a\\nb'");
        expect(lit(['x\ny'], 'array', 'postgresql')).toBe('E\'{"x\\ny"}\'');
        expect(lit('12345678901234567890', 'number', 'mysql')).toBe(
            '12345678901234567890'
        );
        expect(lit('1; drop table t', 'number', 'mysql')).toBe(
            "'1; drop table t'"
        );
        expect(lit(true, 'bool', 'postgresql')).toBe('TRUE');
        expect(lit(false, 'bool', 'clickhouse')).toBe('false');
        const bytes = new Uint8Array([0xab, 0x01]);
        expect(lit(bytes, 'binary', 'postgresql')).toBe("'\\xab01'");
        expect(lit(bytes, 'binary', 'mysql')).toBe("X'ab01'");
        expect(lit(bytes, 'binary', 'clickhouse')).toBe("unhex('ab01')");
        expect(lit([1, 'a "b"', null], 'array', 'postgresql')).toBe(
            `'{"1","a \\"b\\"",NULL}'`
        );
        expect(lit([1, 'a', null], 'array', 'clickhouse')).toBe(
            "[1, 'a', NULL]"
        );
        expect(lit({ a: 1 }, 'json', 'postgresql')).toBe(`'{"a":1}'`);
        expect(lit(null, 'text', 'mysql')).toBe('NULL');
    });

    it('表名按点分开加引号，已带引号的原样用', () => {
        expect(formats.qualifiedTable('public.my table', 'postgresql')).toBe(
            '"public"."my table"'
        );
        expect(formats.qualifiedTable('db.t', 'mysql')).toBe('`db`.`t`');
        expect(formats.qualifiedTable('"Public".t', 'postgresql')).toBe(
            '"Public".t'
        );
        expect(() => formats.qualifiedTable(' ', 'mysql')).toThrow(
            '请填写 INSERT 语句的表名'
        );
    });

    it('认出界面传来的二进制预览', () => {
        expect(formats.isBinaryPreview('0xdead…（共 100 字节）')).toBe(true);
        expect(formats.isBinaryPreview('0xdead')).toBe(false);
    });
});

describe('导出：Excel 日期', () => {
    it('日期、日期时间、时间按原样转成序号', () => {
        expect(excelDate('1900-03-01')).toEqual({ serial: 61, style: 2 });
        expect(excelDate('2026-12-09')).toEqual({ serial: 46365, style: 2 });
        expect(excelDate('2026-12-09 12:00:00')).toEqual({
            serial: 46365.5,
            style: 3,
        });
        expect(excelDate('2026-12-09T06:00:00.5')?.style).toBe(4);
        expect(excelDate('18:00:00')).toEqual({ serial: 0.75, style: 5 });
    });

    it('带时区、超出范围、不合法的按文字写', () => {
        expect(excelDate('2026-12-09 10:00:00+08')).toBeUndefined();
        expect(excelDate('2026-12-09T10:00:00Z')).toBeUndefined();
        expect(excelDate('1899-12-31')).toBeUndefined();
        expect(excelDate('0000-00-00')).toBeUndefined();
        expect(excelDate('2026-02-30')).toBeUndefined();
        expect(excelDate('838:59:59')).toBeUndefined();
        expect(excelDate('1 day 02:00:00')).toBeUndefined();
    });
});

describe('导出：写文件', () => {
    it('CSV 带 BOM、CRLF 换行', async () => {
        const { file, summary } = await exportTo('a.csv', 'csv');
        const text = fs.readFileSync(file, 'utf8');
        expect(text.startsWith('\ufeffid,名称,amount')).toBe(true);
        expect(text.split('\r\n')[1]).toBe(
            '1,"逗号,引号""换行\n",12.50,2026-12-09 10:20:30,true,"{""a"":1}",0xdead'
        );
        expect(text.split('\r\n')[2]).toBe(
            '12345678901234567890,"",,2026-12-09 10:20:30+08,false,"[1,2]",'
        );
        expect(summary).toMatchObject({ rows: 2 });
        expect(fs.existsSync(partPath(file))).toBe(false);
    });

    it('CSV 可以不要 BOM 和列名、用制表符分隔', async () => {
        const { file } = await exportTo('b.csv', 'csv', {
            bom: false,
            header: false,
            delimiter: '\t',
            nullText: 'NULL',
        });
        const first = fs.readFileSync(file, 'utf8').split('\r\n')[1];
        expect(first.split('\t')[2]).toBe('NULL');
    });

    it('JSON 数组和逐行两种写法都能解析', async () => {
        const { file } = await exportTo('a.json', 'json');
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        expect(data).toHaveLength(2);
        expect(data[0]).toMatchObject({ id: 1, amount: 12.5, data: { a: 1 } });
        expect(data[1]).toMatchObject({
            id: '12345678901234567890',
            名称: '',
            amount: null,
            data: [1, 2],
        });
        const lines = await exportTo('a.jsonl', 'json', { style: 'lines' });
        const parsed = fs
            .readFileSync(lines.file, 'utf8')
            .trim()
            .split('\n')
            .map((l) => JSON.parse(l));
        expect(parsed[1].flag).toBe(false);
        const empty = await exportTo('empty.json', 'json', {}, []);
        expect(JSON.parse(fs.readFileSync(empty.file, 'utf8'))).toEqual([]);
    });

    it('INSERT 按设定的行数合成一条语句', async () => {
        const data = Array.from({ length: 5 }, (_, i) => [
            i,
            `n${i}`,
            null,
            null,
            null,
            null,
            null,
        ]);
        const { file } = await exportTo(
            'a.sql',
            'sql',
            { table: 'public.t', rowsPerInsert: 2 },
            data
        );
        const sql = fs.readFileSync(file, 'utf8');
        expect(sql.match(/INSERT INTO "public"\."t"/g)).toHaveLength(3);
        expect(sql).toContain(
            '("id", "名称", "amount", "created", "flag", "data", "raw") VALUES\n(0, \'n0\', NULL'
        );
    });

    it('Excel：数字、布尔、日期是对应类型，带时区的日期和大数字是文字', async () => {
        const { file, summary } = await exportTo('a.xlsx', 'xlsx');
        expect(summary).toMatchObject({ rows: 2, sheets: 1 });
        const files = unzipSync(fs.readFileSync(file));
        expect(Object.keys(files).sort()).toEqual([
            '[Content_Types].xml',
            '_rels/.rels',
            'xl/_rels/workbook.xml.rels',
            'xl/styles.xml',
            'xl/workbook.xml',
            'xl/worksheets/sheet1.xml',
        ]);
        const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
        expect(sheet).toContain('<c r="A2"><v>1</v></c>');
        expect(sheet).toContain('<c r="C2"><v>12.5</v></c>');
        expect(sheet).toMatch(
            /<c r="D2" s="3"><v>46365\.43090277778<\/v><\/c>/
        );
        expect(sheet).toContain('<c r="E2" t="b"><v>1</v></c>');
        expect(sheet).toContain(
            '<t xml:space="preserve">12345678901234567890</t>'
        );
        expect(sheet).toContain(
            '<t xml:space="preserve">2026-12-09 10:20:30+08</t>'
        );
        expect(sheet).not.toContain('r="C3"');
        expect(sheet).toContain('state="frozen"');
    });

    it('Excel 单元格里的回车写成字符引用，打开后不变成换行', async () => {
        const { file } = await exportTo('cr.xlsx', 'xlsx', {}, [
            [1, 'a\r\nb\tc<', null, null, null, null, null],
        ]);
        const files = unzipSync(fs.readFileSync(file));
        const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
        expect(sheet).toContain('<t xml:space="preserve">a&#13;\nb\tc&lt;</t>');
    });

    it('Excel 里 12 位以上的数字设成数字格式，不显示成科学计数', async () => {
        const { file } = await exportTo('big.xlsx', 'xlsx', {}, [
            [1031000000000, null, '123456789012.25', null, null, null, null],
            ['1033000000013', null, '99999999999', null, null, null, null],
            [
                '2125129186950774785',
                null,
                -100000000000,
                null,
                null,
                null,
                null,
            ],
        ]);
        const files = unzipSync(fs.readFileSync(file));
        const styles = strFromU8(files['xl/styles.xml']);
        expect(styles).toContain('<cellXfs count="8">');
        expect(styles).toContain('<xf numFmtId="1" ');
        expect(styles).toContain('formatCode="0.0##"');
        const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
        expect(sheet).toContain('<c r="A2" s="6"><v>1031000000000</v></c>');
        expect(sheet).toContain('<c r="C2" s="7"><v>123456789012.25</v></c>');
        expect(sheet).toContain('<c r="A3" s="6"><v>1033000000013</v></c>');
        expect(sheet).toContain('<c r="C3"><v>99999999999</v></c>');
        expect(sheet).toContain(
            '<t xml:space="preserve">2125129186950774785</t>'
        );
        expect(sheet).toContain('<c r="C4" s="6"><v>-100000000000</v></c>');
    });

    it('Excel 超过每个工作表的行数时续到下一个工作表，或者停止', async () => {
        const data = Array.from({ length: 5 }, (_, i) => [
            i,
            null,
            null,
            null,
            null,
            null,
            null,
        ]);
        const split = await exportTo(
            'split.xlsx',
            'xlsx',
            { maxSheetRows: 2 },
            data
        );
        expect(split.summary).toMatchObject({ rows: 5, sheets: 3 });
        const files = unzipSync(fs.readFileSync(split.file));
        expect(strFromU8(files['xl/workbook.xml'])).toContain('结果 3');
        expect(strFromU8(files['xl/worksheets/sheet3.xml'])).toContain(
            '<c r="A2"><v>4</v></c>'
        );

        const file = path.join(dir, 'stop.xlsx');
        const writer = await createExportWriter({
            file,
            format: 'xlsx',
            columns,
            databaseType: 'postgresql',
            options: { maxSheetRows: 2, overflow: 'stop' },
        });
        expect(await writer.write(data)).toBe(2);
        expect(writer.full).toBe(true);
        expect(await writer.finish()).toMatchObject({
            rows: 2,
            sheets: 1,
            full: true,
        });
    });

    it('取消时删除临时文件，原有的同名文件不受影响', async () => {
        const file = path.join(dir, 'keep.csv');
        fs.writeFileSync(file, '原来的内容');
        const writer = await createExportWriter({
            file,
            format: 'csv',
            columns,
            databaseType: 'postgresql',
        });
        await writer.write(rows);
        expect(fs.existsSync(partPath(file))).toBe(true);
        await writer.abort();
        expect(fs.existsSync(partPath(file))).toBe(false);
        expect(fs.readFileSync(file, 'utf8')).toBe('原来的内容');

        const xlsx = await createExportWriter({
            file: path.join(dir, 'abort.xlsx'),
            format: 'xlsx',
            columns,
            databaseType: 'postgresql',
        });
        await xlsx.write(rows);
        await xlsx.abort();
        expect(fs.existsSync(partPath(path.join(dir, 'abort.xlsx')))).toBe(
            false
        );
    });

    it('完成后覆盖原有的同名文件；记下不完整的二进制', async () => {
        const file = path.join(dir, 'over.csv');
        fs.writeFileSync(file, '旧');
        const writer = await createExportWriter({
            file,
            format: 'csv',
            columns,
            databaseType: 'postgresql',
        });
        await writer.write([
            [1, 'a', null, null, null, null, '0xdead…（共 100 字节）'],
        ]);
        expect(await writer.finish()).toMatchObject({
            rows: 1,
            binaryPreviews: 1,
        });
        expect(fs.readFileSync(file, 'utf8')).toContain('0xdead');
    });
});
