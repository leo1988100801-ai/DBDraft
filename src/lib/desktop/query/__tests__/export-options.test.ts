import { beforeEach, describe, expect, it } from 'vitest';
import {
    DEFAULT_EXPORT_SETTINGS,
    defaultFileName,
    describeSummary,
    guessInsertTable,
    loadExportSettings,
    optionsFor,
    saveExportSettings,
} from '../export-options';

describe('导出选项', () => {
    beforeEach(() => localStorage.clear());

    it('记住上次的选项，缺的项用默认值', () => {
        expect(loadExportSettings()).toEqual(DEFAULT_EXPORT_SETTINGS);
        saveExportSettings({
            ...DEFAULT_EXPORT_SETTINGS,
            format: 'xlsx',
            csv: { ...DEFAULT_EXPORT_SETTINGS.csv, delimiter: ';' },
        });
        const loaded = loadExportSettings();
        expect(loaded.format).toBe('xlsx');
        expect(loaded.csv.delimiter).toBe(';');
        localStorage.setItem(
            'dbdraft.export.settings',
            '{"format":"pdf","json":{}}'
        );
        expect(loadExportSettings().format).toBe('csv');
        localStorage.setItem('dbdraft.export.settings', '不是 JSON');
        expect(loadExportSettings()).toEqual(DEFAULT_EXPORT_SETTINGS);
    });

    it('按格式取选项，INSERT 带上表名', () => {
        expect(optionsFor(DEFAULT_EXPORT_SETTINGS, 'sql', 't')).toEqual({
            rowsPerInsert: 100,
            table: 't',
        });
        expect(optionsFor(DEFAULT_EXPORT_SETTINGS, 'markdown', 't')).toEqual(
            {}
        );
    });

    it('默认文件名带日期时间', () => {
        expect(defaultFileName('订单', new Date(2026, 11, 9, 8, 5, 3))).toBe(
            '订单_20261209_080503'
        );
    });
});

describe('猜 INSERT 的表名', () => {
    it('只查了一张表时取出表名', () => {
        expect(guessInsertTable('select * from orders where id = 1')).toBe(
            'orders'
        );
        expect(guessInsertTable('SELECT a FROM public."My Table" t')).toBe(
            'public."My Table"'
        );
        expect(guessInsertTable('select * from `db`.`t` limit 10')).toBe(
            '`db`.`t`'
        );
        expect(guessInsertTable('select * from 订单')).toBe('订单');
        expect(guessInsertTable("select 'from x' as a from t -- from y")).toBe(
            't'
        );
    });

    it('多张表、子查询、没有 FROM 时返回空', () => {
        expect(guessInsertTable('select * from a join b on a.id = b.id')).toBe(
            ''
        );
        expect(guessInsertTable('select * from a, b')).toBe('');
        expect(guessInsertTable('select * from a x, b')).toBe('');
        expect(guessInsertTable('select * from (select * from a) s')).toBe('');
        expect(guessInsertTable('select 1')).toBe('');
        expect(guessInsertTable('select g from generate_series(1, 10) g')).toBe(
            ''
        );
        expect(guessInsertTable('select * from numbers (10)')).toBe('');
        expect(guessInsertTable('select 1 union select * from t')).toBe('');
    });
});

describe('导出完成后的说明', () => {
    it('写明行数、大小、用时和需要注意的地方', () => {
        expect(
            describeSummary({
                rows: 1234567,
                bytes: 3 * 1024 * 1024,
                file: 'a.xlsx',
                ms: 12345,
                sheets: 2,
                truncatedCells: 3,
            })
        ).toEqual([
            '已导出 1,234,567 行到 a.xlsx（3.0 MB，用时 12 秒）',
            '超过一个工作表的行数上限，分成了 2 个工作表。',
            '3 个单元格超过 Excel 的 32767 字上限，已截断。',
        ]);
        expect(
            describeSummary({
                rows: 1,
                bytes: 10,
                file: 'a.csv',
                ms: 50,
                binaryPreviews: 2,
            })[1]
        ).toContain('2 个二进制值只有前 64 字节');
        expect(
            describeSummary({
                rows: 1048575,
                bytes: 2048,
                file: 'a.xlsx',
                ms: 1000,
                sheets: 1,
                full: true,
            })
        ).toEqual([
            '已导出 1,048,575 行到 a.xlsx（2.0 KB，用时 1.0 秒）',
            '一个工作表最多 1048575 行，已写满，后面的行没有导出；要导出全部请改用 CSV，或选择“分到多个工作表”。',
        ]);
    });
});
