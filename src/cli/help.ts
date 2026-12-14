import type { CliOptionDef } from './args';
import type { CliCommand } from './commands';
import { GLOBAL_OPTIONS } from './commands';

export const LIMITS = [
    '只读取项目文件，不修改项目文件；--out 只写导出文件，已有同名文件时要加 --force 才覆盖。',
    '数据库连接只能用用户在 DBDraft 界面里勾选过“允许命令行使用”、并在本机保存了密码的；命令行不能自己开启授权，也不接受传入密码。',
    '`diff` 只输出增量 DDL，不执行；其中的 DROP 语句只保留为注释。',
    '`query` 一次只执行一条只读语句（SELECT、SHOW、DESCRIBE、不带 ANALYZE 的 EXPLAIN 等），任何连接都不执行写语句和 DDL，并按只读会话执行；默认最多返回 1000 行，全部结果用 --out 导出到文件。每次执行都会记进项目的执行历史，标注“命令行”。',
    '输出默认是 JSON；出错时退出码不为 0，原因写在标准错误里。',
];

export const WORKFLOW = [
    '`dbdraft info` 看项目概况和哪些连接可用；',
    '用户用业务说法提到表时（如“会员”“下单记录”），先 `dbdraft search "<说法>"` 在库表地图里找表；',
    '`dbdraft table <表名>` 看完整的字段、类型、备注和索引；',
    '写 SQL 或改结构前先 `dbdraft rules` 看项目规范；',
    '要看真实数据时用 `dbdraft query "<只读 SQL>" --conn <连接名>`，先用 count 或 limit 控制行数，大量结果用 --out 导出；',
    '要确认真实库和设计是否一致，用 `dbdraft diff --conn <连接名>`，按输出的增量 DDL 由用户决定是否执行；',
    '需要建表脚本或文档时用 `dbdraft ddl`、`dbdraft dict --out <文件.docx>`。',
];

export const EXIT_CODES: [number, string][] = [
    [0, '成功'],
    [1, '执行出错'],
    [2, '命令或参数写错'],
    [3, '被拒绝（连接没有授权、执行写语句等）'],
];

const optionLabel = (o: CliOptionDef) =>
    `--${o.name}${o.value ? ` ${o.value}` : ''}`;

export const usageOf = (c: CliCommand) =>
    [
        'dbdraft',
        c.name,
        ...(c.args ?? []).map((a) => {
            const label = `${a.name}${a.variadic ? '...' : ''}`;
            return a.required ? `<${label}>` : `[${label}]`;
        }),
        ...(c.options?.length ? ['[选项]'] : []),
        ...(c.project ? ['[--project <项目.dbm>]'] : []),
    ].join(' ');

const pad = (rows: [string, string][]) => {
    const width = Math.max(...rows.map(([a]) => a.length));
    return rows.map(([a, b]) => `  ${a.padEnd(width)}  ${b}`);
};

export const renderHelp = (version: string, commands: CliCommand[]) =>
    [
        `DBDraft 命令行 ${version}`,
        '',
        '用法：dbdraft <命令> [参数] [--project <项目.dbm>] [--format json|table]',
        '',
        '命令：',
        ...pad(commands.map((c) => [c.name, c.summary])),
        '',
        '通用选项：',
        ...pad(GLOBAL_OPTIONS.map((o) => [optionLabel(o), o.description])),
        '',
        '用 dbdraft <命令> --help 查看每条命令的参数；给 Agent 看的完整说明用 dbdraft guide。',
    ].join('\n');

export const renderCommandHelp = (c: CliCommand) =>
    [
        usageOf(c),
        '',
        c.summary,
        ...(c.args?.length
            ? [
                  '',
                  '参数：',
                  ...pad(
                      c.args.map((a) => [
                          a.name,
                          `${a.description}${a.required ? '（必填）' : ''}`,
                      ])
                  ),
              ]
            : []),
        ...(c.options?.length
            ? [
                  '',
                  '选项：',
                  ...pad(c.options.map((o) => [optionLabel(o), o.description])),
              ]
            : []),
        '',
        `输出：${c.output}`,
        '',
        '示例：',
        ...c.examples.map((e) => `  ${e}`),
    ].join('\n');

export const commandSpec = (c: CliCommand) => ({
    name: c.name,
    summary: c.summary,
    usage: usageOf(c),
    needsProject: !!c.project,
    arguments: (c.args ?? []).map((a) => ({
        name: a.name,
        description: a.description,
        required: !!a.required,
        variadic: !!a.variadic,
    })),
    options: (c.options ?? []).map((o) => ({
        name: `--${o.name}`,
        ...(o.value ? { value: o.value } : { flag: true }),
        description: o.description,
        ...(o.choices ? { choices: o.choices } : {}),
    })),
    output: c.output,
    examples: c.examples,
});

export const renderGuide = (version: string, commands: CliCommand[]) =>
    [
        `# DBDraft 命令行使用说明（${version}）`,
        '',
        'DBDraft 是数据库表结构设计工具。项目文件（`.dbm`）里有表结构设计、项目规范、库表地图（按业务整理的表目录）和数据库连接（不含密码）。用 `dbdraft` 命令读取这些内容；不写 `--project` 时使用当前目录里唯一的 `.dbm`。',
        '',
        '## 典型流程',
        '',
        ...WORKFLOW.map((s, i) => `${i + 1}. ${s}`),
        '',
        '## 命令',
        '',
        ...commands.flatMap((c) => [
            `### ${c.name}`,
            '',
            c.summary,
            '',
            `- 用法：\`${usageOf(c)}\``,
            ...(c.args ?? []).map(
                (a) =>
                    `- 参数 \`${a.name}\`：${a.description}${a.required ? '（必填）' : ''}`
            ),
            ...(c.options ?? []).map(
                (o) => `- 选项 \`${optionLabel(o)}\`：${o.description}`
            ),
            `- 输出：\`${c.output}\``,
            `- 示例：${c.examples.map((e) => `\`${e}\``).join('；')}`,
            '',
        ]),
        '## 通用选项',
        '',
        ...GLOBAL_OPTIONS.map(
            (o) => `- \`${optionLabel(o)}\`：${o.description}`
        ),
        '',
        '## 限制',
        '',
        ...LIMITS.map((l) => `- ${l}`),
        '',
        '## 退出码',
        '',
        ...EXIT_CODES.map(([code, text]) => `- ${code}：${text}`),
        '',
    ].join('\n');
