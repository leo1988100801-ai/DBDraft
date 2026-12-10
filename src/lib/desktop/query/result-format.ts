import type {
    QueryCell,
    QueryColumn,
    QueryColumnKind,
} from '@/lib/desktop/desktop-bridge';

// 结果网格用到的纯函数：单元格文字、复制格式、排序、筛选、列宽估算。

export type SortDirection = 'asc' | 'desc';

/** 单元格里显示的一行文字；NULL 由界面单独显示。 */
export const cellText = (value: QueryCell): string => {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
};

const MAX_PREVIEW = 300;

export const cellPreview = (value: QueryCell): string => {
    const text = cellText(value).replace(/[\r\n\t]+/g, ' ');
    return text.length > MAX_PREVIEW ? `${text.slice(0, MAX_PREVIEW)}…` : text;
};

const looksLikeJson = (text: string) => /^\s*[[{]/.test(text);

/** 展开单元格时的完整内容：JSON 缩进显示，其他原样。 */
export const cellDetail = (
    value: QueryCell,
    kind?: QueryColumnKind
): { text: string; json: boolean } => {
    if (value === null || value === undefined) {
        return { text: 'NULL', json: false };
    }
    if (typeof value === 'object') {
        return { text: JSON.stringify(value, null, 2), json: true };
    }
    const text = String(value);
    if (kind === 'json' || kind === 'array' || looksLikeJson(text)) {
        try {
            return {
                text: JSON.stringify(JSON.parse(text), null, 2),
                json: true,
            };
        } catch {
            // 不是合法 JSON，按原文显示。
        }
    }
    return { text, json: false };
};

const tsvCell = (value: QueryCell) => {
    if (value === null || value === undefined) return '';
    const text = cellText(value);
    // 带制表符、换行或以引号开头的值按表格软件的习惯加引号，中间的引号原样保留。
    return /[\t\n\r]/.test(text) || text.startsWith('"')
        ? `"${text.replace(/"/g, '""')}"`
        : text;
};

export const toTsv = (
    columns: QueryColumn[],
    rows: QueryCell[][],
    { header = true } = {}
): string =>
    [
        ...(header ? [columns.map((c) => tsvCell(c.name)).join('\t')] : []),
        ...rows.map((row) => row.map(tsvCell).join('\t')),
    ].join('\n');

const mdCell = (value: QueryCell) =>
    value === null || value === undefined
        ? 'NULL'
        : cellText(value)
              .replace(/\\/g, '\\\\')
              .replace(/\|/g, '\\|')
              .replace(/\r?\n/g, '<br>');

export const toMarkdown = (columns: QueryColumn[], rows: QueryCell[][]) => {
    const align = (c: QueryColumn) => (c.kind === 'number' ? '---:' : '---');
    return [
        `| ${columns.map((c) => mdCell(c.name)).join(' | ')} |`,
        `| ${columns.map(align).join(' | ')} |`,
        ...rows.map((row) => `| ${row.map(mdCell).join(' | ')} |`),
    ].join('\n');
};

const collator = new Intl.Collator('zh-CN', { numeric: true });

const compare = (a: QueryCell, b: QueryCell, kind?: QueryColumnKind) => {
    // NULL 总排在最后。
    const aNull = a === null || a === undefined;
    const bNull = b === null || b === undefined;
    if (aNull || bNull) return aNull === bNull ? 0 : aNull ? 1 : -1;
    if (kind === 'number') {
        const x = Number(a);
        const y = Number(b);
        if (!Number.isNaN(x) && !Number.isNaN(y)) {
            // 大整数以字符串传来，超出双精度时按长度和字典序比较。
            if (
                typeof a === 'string' &&
                typeof b === 'string' &&
                !Number.isSafeInteger(x) &&
                /^-?\d+$/.test(a) &&
                /^-?\d+$/.test(b)
            ) {
                const neg = a.startsWith('-');
                if (neg !== b.startsWith('-')) return neg ? -1 : 1;
                const diff =
                    a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
                return neg ? -diff : diff;
            }
            return x - y;
        }
    }
    if (typeof a === 'boolean' && typeof b === 'boolean') {
        return Number(a) - Number(b);
    }
    return collator.compare(cellText(a), cellText(b));
};

/** 返回排好序的行号（不改原数组）。 */
export const sortedIndexes = (
    rows: QueryCell[][],
    indexes: number[],
    column: number,
    direction: SortDirection,
    kind?: QueryColumnKind
): number[] =>
    [...indexes].sort((i, j) => {
        const result = compare(rows[i][column], rows[j][column], kind);
        // NULL 不随方向翻转。
        const aNull = rows[i][column] === null;
        const bNull = rows[j][column] === null;
        if (aNull !== bNull) return result;
        return direction === 'asc' ? result : -result;
    });

/** 任一列包含关键字（不区分大小写）的行号；输入 NULL 时匹配空值。 */
export const filteredIndexes = (rows: QueryCell[][], keyword: string) => {
    const all = rows.map((_, i) => i);
    const needle = keyword.trim().toLowerCase();
    if (!needle) return all;
    const nullOnly = needle === 'null';
    return all.filter((i) =>
        rows[i].some((value) =>
            value === null || value === undefined
                ? nullOnly
                : cellText(value).toLowerCase().includes(needle)
        )
    );
};

const CHAR_PX = 7.2;
const MIN_WIDTH = 60;
const MAX_WIDTH = 360;
const SAMPLE_ROWS = 200;

/** 按列名和前 200 行估算列宽（像素）。 */
export const estimateWidths = (
    columns: QueryColumn[],
    rows: QueryCell[][]
): number[] =>
    columns.map((column, c) => {
        let chars = column.name.length + 2;
        for (const row of rows.slice(0, SAMPLE_ROWS)) {
            const text = cellPreview(row[c]);
            // 中文等宽字符按两个字符算。
            const width = [...text.slice(0, 80)].reduce(
                (sum, ch) => sum + (ch.charCodeAt(0) > 0x2e80 ? 2 : 1),
                0
            );
            if (width > chars) chars = width;
        }
        return Math.round(
            Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, chars * CHAR_PX + 16))
        );
    });
