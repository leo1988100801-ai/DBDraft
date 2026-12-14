import { describe, expect, it } from 'vitest';
import {
    parseColumnList,
    parseSampleRows,
} from '@/lib/desktop/ai-connection-options';

describe('连接的 AI 选项', () => {
    it('样本行数在 1 到 50 之间，填错时用默认 20 行', () => {
        expect(parseSampleRows('5')).toBe(5);
        expect(parseSampleRows('500')).toBe(50);
        expect(parseSampleRows('0')).toBe(20);
        expect(parseSampleRows('abc')).toBe(20);
        expect(parseSampleRows('7.9')).toBe(7);
    });

    it('不发送的列按逗号、顿号、空格分隔，去掉重复', () => {
        expect(parseColumnList(' phone，id_card、*pwd* phone\nemail ')).toEqual(
            ['phone', 'id_card', '*pwd*', 'email']
        );
        expect(parseColumnList('')).toEqual([]);
    });
});
