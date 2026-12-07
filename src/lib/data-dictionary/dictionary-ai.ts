import type { AiBridge } from '@/lib/ai/ai-bridge';
import type { DictTable } from './dictionary-model';

const BATCH_SIZE = 25;
const MAX_DESCRIPTION = 600;

export const DICTIONARY_SYSTEM_PROMPT = [
    '你在为数据库编写数据字典。根据给出的表结构，为每张表写一段业务说明：',
    '- 2～4 句中文，说明这张表记录什么、关键字段的含义或取值、和哪些表关联、典型用法；',
    '- 只依据给出的结构、备注和项目背景推断，没有依据的内容不要编造，拿不准时写“可能”；',
    '- 不要重复罗列所有字段，也不要写设计建议。',
    '只输出 JSON：{"tables":[{"name":"表名","description":"说明"}]}，name 必须和输入的表名完全一致。',
].join('\n');

export const describeTableForAi = (table: DictTable) =>
    [
        `表 ${table.label}${table.comment ? `（${table.comment}）` : ''}${table.isView ? ' [视图]' : ''}`,
        `字段：${table.fields
            .map(
                (f) =>
                    `${f.name} ${f.type}${f.primaryKey ? ' 主键' : ''}${f.comment ? ` ${f.comment}` : ''}`
            )
            .join('；')}`,
        ...(table.relations.length
            ? [`关联：${table.relations.join('；')}`]
            : []),
    ].join('\n');

export const parseDescriptions = (raw: string): Record<string, string> => {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('AI 返回的不是 JSON');
    const data = JSON.parse(raw.slice(start, end + 1)) as {
        tables?: { name?: unknown; description?: unknown }[];
    };
    const result: Record<string, string> = {};
    (Array.isArray(data.tables) ? data.tables : []).forEach((item) => {
        if (
            typeof item?.name === 'string' &&
            typeof item.description === 'string' &&
            item.description.trim()
        ) {
            result[item.name.trim()] = item.description
                .trim()
                .slice(0, MAX_DESCRIPTION);
        }
    });
    return result;
};

/** Business descriptions keyed by table id; batches run one after another. */
export const generateDescriptions = async ({
    bridge,
    modelId,
    tables,
    databaseLabel,
    background,
    onProgress,
    isCancelled,
}: {
    bridge: Pick<AiBridge, 'completeJson'>;
    modelId?: string | null;
    tables: DictTable[];
    databaseLabel: string;
    background?: string;
    onProgress: (done: number, total: number) => void;
    isCancelled: () => boolean;
}): Promise<{ descriptions: Record<string, string>; errors: string[] }> => {
    const descriptions: Record<string, string> = {};
    const errors: string[] = [];
    for (let i = 0; i < tables.length; i += BATCH_SIZE) {
        if (isCancelled()) break;
        const batch = tables.slice(i, i + BATCH_SIZE);
        const user = [
            `数据库：${databaseLabel}`,
            ...(background ? [`项目背景：\n${background}`] : []),
            '表结构：',
            ...batch.map(describeTableForAi),
        ].join('\n\n');
        const response = await bridge.completeJson({
            modelId,
            system: DICTIONARY_SYSTEM_PROMPT,
            user,
        });
        if (isCancelled()) break;
        if (!response.ok) {
            errors.push(response.error);
        } else {
            try {
                const byName = parseDescriptions(response.text);
                batch.forEach((table) => {
                    const text = byName[table.label];
                    if (text) descriptions[table.id] = text;
                });
            } catch (error) {
                errors.push(
                    error instanceof Error ? error.message : String(error)
                );
            }
        }
        onProgress(Math.min(i + BATCH_SIZE, tables.length), tables.length);
    }
    return { descriptions, errors };
};
