import type {
    ExportFormat,
    ExportOptions,
    ExportSummary,
} from '@/lib/desktop/desktop-bridge';

// 导出对话框用到的纯函数：上次的选项、默认文件名、INSERT 的表名、完成后的说明。

export const FORMAT_LABELS: Record<ExportFormat, string> = {
    csv: 'CSV',
    xlsx: 'Excel（.xlsx）',
    json: 'JSON',
    markdown: 'Markdown',
    sql: 'INSERT 语句',
};

export const EXPORT_FORMATS = Object.keys(FORMAT_LABELS) as ExportFormat[];

export interface ExportSettings {
    format: ExportFormat;
    csv: Required<
        Pick<ExportOptions, 'delimiter' | 'header' | 'bom' | 'nullText'>
    >;
    json: Required<Pick<ExportOptions, 'style'>>;
    sql: Required<Pick<ExportOptions, 'rowsPerInsert'>>;
    xlsx: Required<Pick<ExportOptions, 'overflow'>>;
}

export const DEFAULT_EXPORT_SETTINGS: ExportSettings = {
    format: 'csv',
    csv: { delimiter: ',', header: true, bom: true, nullText: '' },
    json: { style: 'array' },
    sql: { rowsPerInsert: 100 },
    xlsx: { overflow: 'split' },
};

const STORAGE_KEY = 'dbdraft.export.settings';

export const loadExportSettings = (): ExportSettings => {
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
        const d = DEFAULT_EXPORT_SETTINGS;
        return {
            format: EXPORT_FORMATS.includes(saved.format)
                ? saved.format
                : d.format,
            csv: { ...d.csv, ...saved.csv },
            json: { ...d.json, ...saved.json },
            sql: { ...d.sql, ...saved.sql },
            xlsx: { ...d.xlsx, ...saved.xlsx },
        };
    } catch {
        return DEFAULT_EXPORT_SETTINGS;
    }
};

export const saveExportSettings = (settings: ExportSettings) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
};

/** 按格式取出要传给主进程的选项。 */
export const optionsFor = (
    settings: ExportSettings,
    format: ExportFormat,
    table: string
): ExportOptions => {
    switch (format) {
        case 'csv':
            return settings.csv;
        case 'json':
            return settings.json;
        case 'sql':
            return { ...settings.sql, table };
        case 'xlsx':
            return settings.xlsx;
        default:
            return {};
    }
};

const pad = (n: number) => String(n).padStart(2, '0');

/** 默认文件名：名称加上日期时间，避免覆盖上一次导出的文件。 */
export const defaultFileName = (name: string, now = new Date()) =>
    `${name}_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

const IDENT = String.raw`(?:"(?:[^"]|"")+"|\x60(?:[^\x60]|\x60\x60)+\x60|[\p{L}_][\p{L}\p{N}_$]*)`;
const FROM_TABLE = new RegExp(
    String.raw`\bfrom\s+(${IDENT}(?:\s*\.\s*${IDENT}){0,2})`,
    'iu'
);

/** 只查了一张表时，从语句里猜出 INSERT 的表名；猜不出时返回空。 */
export const guessInsertTable = (sql: string): string => {
    const text = sql
        .replace(/--[^\n]*/g, ' ')
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/'(?:[^']|'')*'/g, "''");
    if (/\bjoin\b|\bunion\b/i.test(text)) return '';
    const froms = text.match(/\bfrom\b/gi) ?? [];
    if (froms.length !== 1) return '';
    const match = FROM_TABLE.exec(text);
    if (!match) return '';
    const after = text.slice((match.index ?? 0) + match[0].length);
    // FROM f(...) 是函数，FROM a, b 是多张表。
    if (/^\s*\(/.test(after)) return '';
    if (/^\s*(?:as\s+)?[\p{L}_]*\s*,/iu.test(after)) return '';
    return match[1].replace(/\s*\.\s*/g, '.');
};

const formatBytes = (bytes: number) =>
    bytes >= 1024 * 1024
        ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
        : bytes >= 1024
          ? `${(bytes / 1024).toFixed(1)} KB`
          : `${bytes} 字节`;

const formatSeconds = (ms: number) =>
    ms >= 10000
        ? `${Math.round(ms / 1000)} 秒`
        : `${(ms / 1000).toFixed(1)} 秒`;

/** 导出完成后的说明：第一句是结果，后面是需要注意的地方。 */
export const describeSummary = (summary: ExportSummary): string[] => {
    const lines = [
        `已导出 ${summary.rows.toLocaleString('zh-CN')} 行到 ${summary.file}（${formatBytes(summary.bytes)}，用时 ${formatSeconds(summary.ms)}）`,
    ];
    if (summary.full) {
        lines.push(
            '一个工作表最多 1048575 行，已写满，后面的行没有导出；要导出全部请改用 CSV，或选择“分到多个工作表”。'
        );
    } else if (summary.sheets && summary.sheets > 1) {
        lines.push(
            `超过一个工作表的行数上限，分成了 ${summary.sheets} 个工作表。`
        );
    }
    if (summary.truncatedCells) {
        lines.push(
            `${summary.truncatedCells} 个单元格超过 Excel 的 32767 字上限，已截断。`
        );
    }
    if (summary.binaryPreviews) {
        lines.push(
            `${summary.binaryPreviews} 个二进制值只有前 64 字节的预览，不完整；要导出完整内容请用“整条查询导出”。`
        );
    }
    return lines;
};
