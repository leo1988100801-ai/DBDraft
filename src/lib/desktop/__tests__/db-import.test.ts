import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const archiver = require('archiver');
const {
    readCsv,
    detectCsv,
} = require('../../../../electron/db/import/csv-read.cjs');
const {
    readXlsx,
    listSheets,
    serialToText,
    customKind,
} = require('../../../../electron/db/import/xlsx-read.cjs');
const {
    columnKind,
    convertValue,
} = require('../../../../electron/db/import/values.cjs');
const imports = require('../../../../electron/db/import/run.cjs');
const sessions = require('../../../../electron/db/sessions.cjs');
const { createXlsxWriter } = require('../../../../electron/db/export/xlsx.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbdraft-import-'));
const dbFile = path.join(dir, 'import.db');
const owner = 9201;
const databaseType = 'sqlite';
const connection = { host: dbFile };
const guard = { env: 'dev', readOnly: false, name: '测试' };

const write = (name: string, content: string | Buffer) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    return file;
};

async function readAll(
    iterable: AsyncIterable<{ line: number; values: string[] }[]>
) {
    const rows: { line: number; values: string[] }[] = [];
    for await (const batch of iterable) rows.push(...batch);
    return rows;
}

const query = (sql: string) => {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
        return db.prepare(sql).all() as Record<string, unknown>[];
    } finally {
        db.close();
    }
};

const resetTable = () => {
    const db = new DatabaseSync(dbFile);
    db.exec(`DROP TABLE IF EXISTS imp;
CREATE TABLE imp (id INTEGER PRIMARY KEY, name TEXT NOT NULL, amount REAL, born TEXT, flag BOOLEAN, code TEXT,
  shout TEXT GENERATED ALWAYS AS (upper(name)) VIRTUAL);
DROP VIEW IF EXISTS imp_v;
CREATE VIEW imp_v AS SELECT id FROM imp;`);
    db.close();
};

// 按 Excel 的写法做一个工作簿：共享字符串、日期样式、行内字符串、布尔、隐藏的工作表、1904 日期系统可选。
async function writeExcelStyle(file: string, { date1904 = false } = {}) {
    const out = fs.createWriteStream(file);
    const zip = archiver('zip');
    zip.pipe(out);
    const strings = [
        '编号',
        '名称',
        '日期',
        '金额',
        '长编号',
        '时间',
        '张三 & <李四>',
        '123456789012345678901',
    ];
    const sheet = new PassThrough();
    zip.append(sheet, { name: 'xl/worksheets/sheet2.xml' });
    sheet.end(
        `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
            `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c><c r="F1" t="s"><v>5</v></c><c r="G1"><v>1</v></c></row>` +
            `<row r="2"><c r="A2"><v>1</v></c><c r="B2" t="s"><v>6</v></c><c r="C2" s="1"><v>45296</v></c><c r="D2"><v>12.5</v></c><c r="E2" t="s"><v>7</v></c><c r="F2" s="3"><v>0.5</v></c><c r="G2" t="b"><v>1</v></c></row>` +
            `<row r="4"><c r="A4"><v>2</v></c><c r="B4" t="inlineStr"><is><t>行内</t></is></c><c r="C4" s="2"><v>45296.75</v></c><c r="E4"><v>1.2345678901234568E+20</v></c></row>` +
            `<row r="5"><c r="A5" t="s"><v>0</v></c></row>` +
            `</sheetData></worksheet>`
    );
    zip.append(
        `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings
            .map(
                (s) =>
                    `<si><t>${s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</t></si>`
            )
            .join('')}</sst>`,
        { name: 'xl/sharedStrings.xml' }
    );
    zip.append(
        `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="176" formatCode="yyyy&quot;年&quot;m&quot;月&quot;d&quot;日&quot; h:mm"/></numFmts><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="176"/><xf numFmtId="21"/></cellXfs></styleSheet>`,
        { name: 'xl/styles.xml' }
    );
    zip.append(
        `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr${date1904 ? ' date1904="1"' : ''}/><sheets><sheet name="隐藏" sheetId="1" state="hidden" r:id="rId1"/><sheet name="数据" sheetId="2" r:id="rId2"/></sheets></workbook>`,
        { name: 'xl/workbook.xml' }
    );
    zip.append(
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="worksheet" Target="/xl/worksheets/sheet2.xml"/></Relationships>`,
        { name: 'xl/_rels/workbook.xml.rels' }
    );
    zip.append(
        '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>不该读到</t></is></c></row></sheetData></worksheet>',
        {
            name: 'xl/worksheets/sheet1.xml',
        }
    );
    await zip.finalize();
    await new Promise<void>((r) => out.on('close', () => r()));
    return file;
}

beforeAll(resetTable);
afterAll(async () => {
    await sessions.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('导入：读 CSV', () => {
    it('UTF-8、带 BOM、GBK、UTF-16 都能读；自动识别分隔符', async () => {
        const plain = write('a.csv', 'id,名称\r\n1,中文\r\n');
        const bom = write('b.csv', '\uFEFFid;名称\n1;中文\n');
        const gbk = write(
            'c.csv',
            Buffer.concat([
                Buffer.from('id\t'),
                Buffer.from([0xc3, 0xfb, 0xb3, 0xc6]),
                Buffer.from('\r\n1\t'),
                Buffer.from([0xd6, 0xd0, 0xce, 0xc4]),
                Buffer.from('\r\n'),
            ])
        );
        const utf16 = write(
            'd.csv',
            Buffer.concat([
                Buffer.from([0xff, 0xfe]),
                Buffer.from('id,名称\r\n1,中文\r\n', 'utf16le'),
            ])
        );
        for (const [file, encoding, delimiter] of [
            [plain, 'utf-8', ','],
            [bom, 'utf-8', ';'],
            [gbk, 'gbk', '\t'],
            [utf16, 'utf-16le', ','],
        ]) {
            expect(await detectCsv(file)).toMatchObject({
                encoding,
                delimiter,
            });
            const rows = await readAll(readCsv(file));
            expect(rows.map((r) => r.values)).toEqual([
                ['id', '名称'],
                ['1', '中文'],
            ]);
        }
    });

    it('引号里的分隔符、换行、成对引号；跨读取块也正确；空行跳过', async () => {
        const long = 'x'.repeat(256 * 1024 - 12);
        const file = write(
            'q.csv',
            `a,b\n"${long}""y",2\n\n"多\r\n行","有,逗号"\n3,"末尾"`
        );
        const rows = await readAll(readCsv(file));
        expect(rows.map((r) => r.line)).toEqual([1, 2, 4, 5]);
        expect(rows[1].values).toEqual([`${long}"y`, '2']);
        expect(rows[2].values).toEqual(['多\r\n行', '有,逗号']);
        expect(rows[3].values).toEqual(['3', '末尾']);
    });
});

describe('导入：读 Excel', () => {
    it('共享字符串、日期样式、自定义中文日期、时间、行内字符串、布尔、长编号；跳过隐藏的工作表', async () => {
        const file = await writeExcelStyle(path.join(dir, 'excel.xlsx'));
        expect(await listSheets(file)).toEqual(['数据']);
        const rows = await readAll(readXlsx(file));
        expect(rows.map((r) => r.line)).toEqual([1, 2, 4, 5]);
        expect(rows[1].values).toEqual([
            '1',
            '张三 & <李四>',
            '2024-01-05',
            '12.5',
            '123456789012345678901',
            '12:00:00',
            'TRUE',
        ]);
        expect(rows[2].values).toEqual([
            '2',
            '行内',
            '2024-01-05 18:00:00',
            '',
            '1.2345678901234568E+20',
        ]);
        await expect(
            readAll(readXlsx(file, { sheet: '不存在' }))
        ).rejects.toThrow('找不到工作表“不存在”');
    });

    it('1904 日期系统；格式判断', async () => {
        const file = await writeExcelStyle(path.join(dir, 'excel1904.xlsx'), {
            date1904: true,
        });
        const rows = await readAll(readXlsx(file, { sheet: '数据' }));
        expect(rows[1].values[2]).toBe('2028-01-06');
        expect(serialToText('45296.5', 'date', false)).toBe(
            '2024-01-05 12:00:00'
        );
        expect(customKind('yyyy"年"m"月"d"日"')).toBe('date');
        expect(customKind('[h]:mm:ss')).toBe('time');
        expect(customKind('#,##0.00')).toBeNull();
        expect(customKind('"m"0.00')).toBeNull();
    });

    it('项目自己导出的文件：长编号按文字、日期按文字', async () => {
        const file = path.join(dir, 'own.xlsx');
        const out = fs.createWriteStream(file);
        const writer = createXlsxWriter(out, [
            { name: 'id', kind: 'number' },
            { name: '长编号', kind: 'text' },
            { name: '时间', kind: 'time' },
        ]);
        await writer.write([
            ['1', '1234567890123456789', '2026-12-16 10:20:30'],
        ]);
        await writer.finish();
        await new Promise<void>((r) => out.on('close', () => r()));
        const rows = await readAll(readXlsx(file));
        expect(rows[1].values).toEqual([
            '1',
            '1234567890123456789',
            '2026-12-16 10:20:30',
        ]);
    });

    it('不是 xlsx 时给出中文提示', async () => {
        const file = write('bad.xlsx', 'not a zip');
        await expect(listSheets(file)).rejects.toThrow('不是有效的 Excel 文件');
    });
});

describe('导入：类型检查和转换', () => {
    it('列的大类', () => {
        expect(columnKind('pg', 'timestamp without time zone')).toBe(
            'datetime'
        );
        expect(columnKind('pg', 'character varying(20)')).toBe('text');
        expect(columnKind('mysql', 'tinyint(1)')).toBe('bool');
        expect(columnKind('mysql', 'int unsigned')).toBe('int');
        expect(columnKind('mssql', 'bit')).toBe('bool');
        expect(columnKind('ora', 'NUMBER')).toBe('num');
        expect(columnKind('ch', 'Nullable(LowCardinality(String))')).toBe(
            'text'
        );
        expect(columnKind('ch', 'Nullable(DateTime64(3))')).toBe('datetime');
        expect(columnKind('sqlite', 'BIGINT')).toBe('int');
    });

    it('数字、布尔、日期的转换和报错', () => {
        const c = (kind: string) => ({ name: 'x', type: '', kind });
        expect(convertValue('pg', c('int'), ' 42 ')).toEqual({ sql: '42' });
        expect(convertValue('pg', c('int'), '1,234')).toEqual({ sql: '1234' });
        expect(convertValue('pg', c('int'), '7.00')).toEqual({ sql: '7' });
        expect(
            convertValue('pg', c('int'), '1.2345678901234568E+20').error
        ).toContain('科学计数法');
        expect(convertValue('pg', c('int'), 'abc').error).toBe('“abc”不是整数');
        expect(convertValue('pg', c('num'), '-1.5e3')).toEqual({
            sql: '-1.5e3',
        });
        expect(convertValue('pg', c('bool'), '是')).toEqual({ sql: 'TRUE' });
        expect(convertValue('mysql', c('bool'), 'false')).toEqual({ sql: '0' });
        expect(convertValue('pg', c('date'), '2024/1/5')).toEqual({
            sql: "'2024-01-05'",
        });
        expect(convertValue('pg', c('date'), '2024年1月5日')).toEqual({
            sql: "'2024-01-05'",
        });
        expect(convertValue('pg', c('date'), '2024-02-30').error).toContain(
            '不是日期'
        );
        expect(
            convertValue('pg', c('date'), '2024-01-05 10:00').error
        ).toContain('只能是日期');
        expect(
            convertValue('pg', c('datetime'), '2024-01-05T10:00:00Z')
        ).toEqual({ sql: "'2024-01-05 10:00:00+00'" });
        expect(
            convertValue('mysql', c('datetime'), '2024-01-05T10:00:00+08:00')
                .error
        ).toContain('带时区');
        expect(
            convertValue('ora', c('datetime'), '2024-01-05 10:00:00.5')
        ).toEqual({ sql: "TIMESTAMP '2024-01-05 10:00:00.5'" });
        expect(convertValue('mssql', c('date'), '2024-01-05')).toEqual({
            sql: "'20240105'",
        });
        expect(
            convertValue('mssql', c('datetime'), '2024-01-05 08:00')
        ).toEqual({ sql: "'2024-01-05T08:00:00'" });
        expect(convertValue('pg', c('time'), '8:05')).toEqual({
            sql: "'08:05:00'",
        });
        expect(convertValue('pg', c('int'), '')).toEqual({ sql: 'NULL' });
        expect(convertValue('pg', c('text'), '')).toEqual({ sql: 'NULL' });
        expect(
            convertValue('pg', c('text'), '', { emptyAsNull: false })
        ).toEqual({ sql: "''" });
        const required = { ...c('int'), notNull: true };
        expect(convertValue('pg', required, ' ').error).toBe('不能为空');
        expect(convertValue('ch', required, '')).toEqual({ sql: 'NULL' });
        expect(convertValue('pg', c('text'), "a'b\\")).toEqual({
            sql: "E'a''b\\\\'",
        });
        expect(convertValue('ch', c('text'), "a'b\\")).toEqual({
            sql: "'a\\'b\\\\'",
        });
    });
});

describe('导入：写进 SQLite 表', () => {
    const base = {
        owner,
        databaseType,
        connection,
        guard,
        confirm: {},
        table: { name: 'imp' },
    };
    const mapping = [
        { column: 'id', source: 0 },
        { column: 'name', source: 1 },
        { column: 'amount', source: 2 },
        { column: 'born', source: 3 },
        { column: 'flag', source: 4 },
        { column: 'code', source: 5 },
    ];
    const csvOf = (
        rows: number,
        mutate?: (i: number, cells: string[]) => string[]
    ) => {
        const lines = ['id,name,amount,born,flag,code'];
        for (let i = 1; i <= rows; i++) {
            const cells = [
                String(i),
                `名${i}`,
                String(i * 1.5),
                '2024-01-05',
                i % 2 ? '是' : '否',
                `00${i}`,
            ];
            lines.push((mutate ? mutate(i, cells) : cells).join(','));
        }
        return `${lines.join('\r\n')}\r\n`;
    };
    let job = 0;
    const run = (file: string, extra: Record<string, unknown> = {}) =>
        imports.runImport({
            ...base,
            jobId: `j${++job}`,
            token: imports.registerImportFile(owner, file),
            mapping,
            options: {},
            ...extra,
        });

    it('表的列、生成列不能导入；视图、只读连接不能导入', async () => {
        const info = await imports.importTableInfo({
            owner,
            databaseType,
            connection,
            table: { name: 'imp' },
        });
        expect(info).toMatchObject({
            importable: true,
            transactional: true,
            target: '"imp"',
        });
        expect(
            info.columns.find((c: { name: string }) => c.name === 'shout')
                .readOnly
        ).toContain('生成列');
        expect(
            info.columns.find((c: { name: string }) => c.name === 'flag').kind
        ).toBe('bool');
        expect(
            await imports.importTableInfo({
                owner,
                databaseType,
                connection,
                table: { name: 'imp_v' },
            })
        ).toMatchObject({
            importable: false,
            reason: '视图不能导入数据',
        });
        expect(
            await imports.importTableInfo({
                owner,
                databaseType,
                connection: { ...connection, readOnly: true },
                table: { name: 'imp' },
            })
        ).toMatchObject({
            importable: false,
            reason: '只读连接，不能导入数据',
        });
        await expect(
            run(write('ro.csv', csvOf(1)), {
                guard: { ...guard, readOnly: true },
            })
        ).rejects.toThrow('只读');
    });

    it('预览：前 20 行、同名列自动对上、标出不合法的值', async () => {
        const file = write(
            'p.csv',
            csvOf(30, (i, cells) =>
                i === 3 ? [cells[0], cells[1], 'abc', ...cells.slice(3)] : cells
            )
        );
        const info = await imports.importTableInfo({
            owner,
            databaseType,
            connection,
            table: { name: 'imp' },
        });
        const preview = await imports.previewImport({
            owner,
            token: imports.registerImportFile(owner, file),
            options: {},
            databaseType,
            info,
        });
        expect(preview).toMatchObject({
            format: 'csv',
            encoding: 'utf-8',
            delimiter: ',',
        });
        expect(preview.header).toEqual([
            'id',
            'name',
            'amount',
            'born',
            'flag',
            'code',
        ]);
        expect(preview.rows).toHaveLength(20);
        expect(preview.rows[0]).toEqual({
            line: 2,
            values: ['1', '名1', '1.5', '2024-01-05', '是', '001'],
        });
        expect(preview.mapping).toEqual(mapping);
        expect(preview.checks[2]).toEqual([
            { column: 'amount', error: '“abc”不是数字' },
        ]);
        expect(preview.checks[0]).toEqual([]);
    });

    it('全部导入；文字列保留前导零；在一个事务里提交', async () => {
        resetTable();
        const progress: number[] = [];
        const result = await run(write('ok.csv', csvOf(1200)), {
            onProgress: (p: { imported: number }) => progress.push(p.imported),
        });
        expect(result).toMatchObject({
            status: 'done',
            read: 1200,
            imported: 1200,
            skipped: 0,
            rolledBack: false,
        });
        expect(progress.at(-1)).toBe(1200);
        expect(query('SELECT count(*) AS n, sum(flag) AS t FROM imp')).toEqual([
            { n: 1200, t: 600 },
        ]);
        expect(query('SELECT code, born FROM imp WHERE id = 7')).toEqual([
            { code: '007', born: '2024-01-05' },
        ]);
    });

    it('第 500 行类型不对：全部回滚，提示行号和原因', async () => {
        resetTable();
        const file = write(
            'bad500.csv',
            csvOf(1200, (i, cells) =>
                i === 500
                    ? [cells[0], cells[1], '十二', ...cells.slice(3)]
                    : cells
            )
        );
        const result = await run(file);
        expect(result).toMatchObject({
            status: 'failed',
            imported: 0,
            rolledBack: true,
            line: 501,
        });
        expect(result.error).toBe('第 501 行，列 amount：“十二”不是数字');
        expect(query('SELECT count(*) AS n FROM imp')).toEqual([{ n: 0 }]);
    });

    it('数据库报错（主键重复、非空）：全部回滚，找出出错的行', async () => {
        resetTable();
        const file = write(
            'dup.csv',
            csvOf(1200, (i, cells) =>
                i === 700 ? ['3', ...cells.slice(1)] : cells
            )
        );
        const result = await run(file);
        expect(result).toMatchObject({
            status: 'failed',
            rolledBack: true,
            line: 701,
        });
        expect(result.error).toMatch(/^第 701 行写入失败：.*UNIQUE/);
        expect(query('SELECT count(*) AS n FROM imp')).toEqual([{ n: 0 }]);
    });

    it('跳过出错的行：其余行导入，出错的行连同原因写到单独的文件', async () => {
        resetTable();
        const file = write(
            'skip.csv',
            csvOf(1200, (i, cells) =>
                i === 500
                    ? [cells[0], cells[1], '十二', ...cells.slice(3)]
                    : i === 700
                      ? ['3', ...cells.slice(1)]
                      : i === 900
                        ? [cells[0], '', ...cells.slice(2)]
                        : cells
            )
        );
        const result = await run(file, { mode: 'skip' });
        expect(result).toMatchObject({
            status: 'done',
            read: 1200,
            imported: 1197,
            skipped: 3,
        });
        expect(result.errorFile).toMatch(/^skip-出错的行-\d{8}-\d{6}\.csv$/);
        expect(query('SELECT count(*) AS n FROM imp')).toEqual([{ n: 1197 }]);
        const errorFile = path.join(dir, result.errorFile);
        const text = fs.readFileSync(errorFile, 'utf8');
        expect(
            text.startsWith(
                '\uFEFFid,name,amount,born,flag,code,行号,出错原因\r\n'
            )
        ).toBe(true);
        const errorRows = await readAll(readCsv(errorFile));
        const errorList = errorRows.slice(1);
        expect(errorList.map((r) => r.values[0])).toEqual(['500', '3', '900']);
        expect(errorList.map((r) => r.values[6])).toEqual([
            '501',
            '701',
            '901',
        ]);
        expect(errorList[0].values[7]).toBe('列 amount：“十二”不是数字');
        expect(errorList[1].values[7]).toMatch(/^写入失败：.*UNIQUE/);
        expect(errorList[2].values[7]).toBe('列 name：不能为空');
        expect(imports.errorFileOf(owner, `j${job}`)).toBe(errorFile);
    });

    it('取消：已写入的行全部回滚', async () => {
        resetTable();
        const file = write('big.csv', csvOf(60000));
        const jobId = `cancel-${++job}`;
        let asked = false;
        const result = await imports.runImport({
            ...base,
            jobId,
            token: imports.registerImportFile(owner, file),
            mapping,
            options: {},
            onProgress: (p: { imported: number }) => {
                if (!asked && p.imported > 0) {
                    asked = true;
                    imports.cancelImport({ owner, jobId });
                }
            },
        });
        expect(result).toMatchObject({
            status: 'cancelled',
            imported: 0,
            rolledBack: true,
        });
        expect(result.error).toBe('导入已取消，已写入的行全部回滚');
        expect(query('SELECT count(*) AS n FROM imp')).toEqual([{ n: 0 }]);
    });

    it('Excel 导入；没有列名行时按位置对上；只有列名行时报没有数据', async () => {
        resetTable();
        const file = await writeExcelStyle(path.join(dir, 'imp.xlsx'));
        const result = await run(file, {
            options: { sheet: '数据' },
            mapping: [
                { column: 'id', source: 0 },
                { column: 'name', source: 1 },
                { column: 'born', source: 2 },
                { column: 'code', source: 4 },
            ],
            mode: 'skip',
        });
        expect(result).toMatchObject({
            status: 'done',
            imported: 2,
            skipped: 1,
        });
        expect(
            query('SELECT id, name, born, code FROM imp ORDER BY id')
        ).toEqual([
            {
                id: 1,
                name: '张三 & <李四>',
                born: '2024-01-05',
                code: '123456789012345678901',
            },
            {
                id: 2,
                name: '行内',
                born: '2024-01-05 18:00:00',
                code: '1.2345678901234568E+20',
            },
        ]);
        const headerOnly = write('header.csv', 'id,name\r\n');
        expect(await run(headerOnly)).toMatchObject({
            status: 'failed',
            error: '文件里没有数据',
        });
        const noHeader = await imports.previewImport({
            owner,
            token: imports.registerImportFile(
                owner,
                write('nohead.csv', '1,甲\r\n2,乙\r\n')
            ),
            options: { header: false },
            databaseType,
            info: await imports.importTableInfo({
                owner,
                databaseType,
                connection,
                table: { name: 'imp' },
            }),
        });
        expect(noHeader.header).toEqual(['第 1 列', '第 2 列']);
        expect(noHeader.mapping.slice(0, 3)).toEqual([
            { column: 'id', source: 0 },
            { column: 'name', source: 1 },
            { column: 'amount', source: null },
        ]);
    });
});
