export const DEFAULT_SAMPLE_ROWS = 20;
export const MAX_SAMPLE_ROWS = 50;

export const parseSampleRows = (text: string) => {
    const n = Math.trunc(Number(text));
    return Number.isFinite(n) && n > 0
        ? Math.min(n, MAX_SAMPLE_ROWS)
        : DEFAULT_SAMPLE_ROWS;
};

/** 逗号、顿号、分号、空格或换行分隔的列名。 */
export const parseColumnList = (text: string) => [
    ...new Set(
        text
            .split(/[\s,，、;；]+/)
            .map((c) => c.trim())
            .filter(Boolean)
    ),
];
