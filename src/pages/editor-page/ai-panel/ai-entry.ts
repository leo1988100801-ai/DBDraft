import type { DBTable } from '@/lib/domain/db-table';
import type { ExplainResult } from '@/lib/desktop/desktop-bridge';
import { isAiSupported } from '@/lib/ai/ai-settings-store';
import { useProject } from '@/lib/desktop/project/project-store';
import { askAi } from './ai-panel-store';

export const useAiEntryAvailable = () => !!useProject() && isAiSupported();

export interface AiTableAction {
    id: string;
    label: string;
    run: () => void;
}

const tableLabel = (table: Pick<DBTable, 'name' | 'schema'>) =>
    table.schema ? `${table.schema}.${table.name}` : table.name;

/** Target wording for prompts: a few tables by name, or a whole group. */
export const tablesTarget = (tables: Pick<DBTable, 'name' | 'schema'>[]) =>
    `表${tables.map((t) => `「${tableLabel(t)}」`).join('')}`;

export const groupTarget = (group: string) => `分组「${group}」里的所有表`;

export const aiTableActions = (target: string): AiTableAction[] => [
    {
        id: 'comments',
        label: '补全备注',
        run: () =>
            askAi({
                text: `为${target}补全缺少的中文备注（表注释和字段注释），给出修改提案`,
                send: true,
            }),
    },
    {
        id: 'review',
        label: '检查规范',
        run: () =>
            askAi({
                text: `按当前数据库的设计规范检查${target}，列出问题并给出修改提案`,
                send: true,
            }),
    },
    {
        id: 'indexes',
        label: '索引建议',
        run: () =>
            askAi({
                text: `根据字段含义、查询习惯和表之间的关系，检查${target}是否缺少或多余索引，给出修改提案`,
                send: true,
            }),
    },
    {
        id: 'edit',
        label: '让 AI 修改…',
        run: () => askAi({ text: `修改${target}：`, send: false }),
    },
];

/** 把语句和执行计划作为附件填进输入框，由用户补充后自己发送。 */
export const askAiExplainPlan = (
    plan: Pick<ExplainResult, 'statement' | 'analyze' | 'raw' | 'format'>,
    databaseLabel: string
) =>
    askAi({
        text: `请分析附件里这条 ${databaseLabel} 查询的${plan.analyze ? '实际执行结果' : '执行计划'}：用通俗的话说明数据库是怎么执行它的、${plan.analyze ? '时间主要花在哪一步' : '哪一步代价最大'}，指出全表扫描、${plan.analyze ? '估算行数和实际相差大、' : ''}排序或临时表等问题，并结合表结构给出具体的优化办法（例如加什么索引、怎样改写语句、是否需要更新统计信息）。`,
        send: false,
        files: [
            { name: '查询.sql', text: plan.statement },
            {
                name: plan.format === 'json' ? '执行计划.json' : '执行计划.txt',
                text: plan.raw ?? '',
            },
        ],
    });

export const askAiCreateTable = (group?: string | null) =>
    askAi({
        text: group
            ? `帮我在分组「${group}」里设计一张新表：`
            : '帮我设计一张新表：',
        send: false,
    });
