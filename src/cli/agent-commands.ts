import {
    MAX_DIRECTORY_DOMAINS,
    schemaMapDomains,
} from '@/lib/ai/schema-search';
import { CliError, EXIT } from './args';
import type { CliCommand } from './commands';
import { ENV_LABEL, type LoadedProject } from './project';

export const AGENTS_BEGIN =
    '<!-- dbdraft:begin 由 dbdraft agent-init 生成，重新执行会更新这一段 -->';
export const AGENTS_END = '<!-- dbdraft:end -->';

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** AGENTS.md 里的 DBDraft 段落：只写项目文件里有的内容，不写本机的授权状态。 */
export const agentsSection = (project: LoadedProject) => {
    const { diagram, ai, connections } = project.file;
    const file = fileName(project.path);
    const tables = (diagram.tables ?? []).filter((t) => !t.isView).length;
    const entries = ai?.schemaMap?.entries ?? [];
    const domains = schemaMapDomains(entries);
    const shown = domains
        .slice(0, MAX_DIRECTORY_DOMAINS)
        .map(([d, n]) => `${d}（${n}）`)
        .join('、');
    const more =
        domains.length > MAX_DIRECTORY_DOMAINS
            ? ` 等 ${domains.length} 个`
            : '';
    return [
        AGENTS_BEGIN,
        '',
        '## DBDraft 数据库设计',
        '',
        `本目录的数据库设计在 DBDraft 项目 \`${file}\` 里（${diagram.databaseType}，${tables} 张表）。`,
        '',
        `- 用 DBDraft 的 MCP 工具时，\`project\` 传 \`${file}\` 的绝对路径（与本文件在同一目录）；用命令行时在本目录执行 \`dbdraft <命令>\`。`,
        entries.length
            ? `- 库表地图：业务域 ${shown}${more}。用户用业务说法提到表时，先用 \`search_schema\`（命令行 \`dbdraft search\`）找表。`
            : '- 库表地图还没有生成业务说明；找表时用 `get_diagram_overview`（命令行 `dbdraft tables`）浏览。',
        connections.length
            ? `- 连接：${connections
                  .map(
                      (c) =>
                          `${c.name}（${ENV_LABEL[c.env] ?? c.env}${c.readOnly ? '，只读' : ''}）`
                  )
                  .join(
                      '、'
                  )}。本机能否使用以 \`list_connections\`（命令行 \`dbdraft info\`）为准；不可用时请用户在 DBDraft 里勾选“允许命令行使用”并保存密码。`
            : '- 项目里还没有数据库连接。',
        '- 写 SQL 或讨论改结构前，先用 `get_rules`（命令行 `dbdraft rules`）看项目规范。',
        '- 只能执行只读查询；要写数据或改表结构时，给出 SQL 或建议，由用户在 DBDraft 里处理。完整用法见 `dbdraft guide`。',
        '',
        AGENTS_END,
    ].join('\n');
};

/** 把段落放进已有内容：有旧段落就替换，没有就追加到末尾。 */
export const mergeAgentsFile = (
    current: string | undefined,
    section: string
) => {
    if (current === undefined) return `${section}\n`;
    const eol = current.includes('\r\n') ? '\r\n' : '\n';
    const block = section.replace(/\n/g, eol);
    const begin = current.indexOf('<!-- dbdraft:begin');
    const end = current.indexOf(AGENTS_END);
    if (begin >= 0 && end > begin) {
        return (
            current.slice(0, begin) +
            block +
            current.slice(end + AGENTS_END.length)
        );
    }
    const base = current.replace(/(\r?\n)*$/, '');
    return base ? `${base}${eol}${eol}${block}${eol}` : `${block}${eol}`;
};

export const agentInit: CliCommand = {
    name: 'agent-init',
    summary:
        '在项目所在目录的 AGENTS.md 里写入 DBDraft 段落（项目文件、数据库类型、业务域、连接名），让在这个目录工作的 Agent 知道怎么用 DBDraft；原有内容不变，重复执行只更新这一段',
    project: true,
    output: '{ file, action: created | appended | updated | unchanged }',
    examples: ['dbdraft agent-init --project D:/项目/订单.dbm'],
    run: ({ host, project }) => {
        const p = project();
        const file = host.resolvePath(
            host.resolvePath(p.path, '..'),
            'AGENTS.md'
        );
        const current = host.exists(file) ? host.readText(file) : undefined;
        const next = mergeAgentsFile(current, agentsSection(p));
        const action =
            current === undefined
                ? 'created'
                : current === next
                  ? 'unchanged'
                  : current.includes('<!-- dbdraft:begin') &&
                      current.includes(AGENTS_END)
                    ? 'updated'
                    : 'appended';
        if (action !== 'unchanged') {
            try {
                host.writeFile(file, next);
            } catch (error) {
                throw new CliError(
                    `写入 ${file} 失败：${error instanceof Error ? error.message : String(error)}`,
                    EXIT.ERROR
                );
            }
        }
        const label = {
            created: '已新建',
            appended: '已追加 DBDraft 段落到',
            updated: '已更新 DBDraft 段落：',
            unchanged: '内容没有变化，未改动',
        }[action];
        return { data: { file, action }, text: `${label} ${file}` };
    },
};
