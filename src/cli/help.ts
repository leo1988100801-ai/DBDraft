import type { CliOptionDef } from './args';
import type { CliCommand } from './commands';
import { GLOBAL_OPTIONS } from './commands';

export const CONN_FILE_EXAMPLE = [
    '[测试库]',
    'type = postgresql',
    'host = 10.0.0.1',
    'port = 5432',
    'user = reader',
    'database = risk',
    'ssl = false',
    '; 环境：dev、test、staging、prod',
    'env = test',
    'readonly = true',
];

export const LIMITS = [
    '只有 `new`、`conn add` 会写项目文件，其余命令只读取；项目正在 DBDraft 界面里打开时拒绝写入（先在界面里关闭项目）；`new --force` 覆盖前在同目录留一份带时间的备份。--out 只写导出文件，已有同名文件时要加 --force 才覆盖。',
    '数据库连接只能用用户在 DBDraft 界面里勾选过“允许命令行使用”、并在本机保存了密码的；命令行不能自己开启授权，不接受用参数或配置文件传入密码，桌面版也不接受环境变量里的密码。`conn add`、`conn password`、`new --conn-file` 只在交互终端里让用户亲手输入密码，不是交互终端时只加连接、之后在界面里填写。',
    'Linux 服务器版没有界面：“允许命令行使用”由用户在交互终端里执行 `dbdraft conn allow <连接名>` 并输入连接名确认，脚本和 Agent 不能代为确认；密码用 `dbdraft conn password <连接名>` 加密保存，或由用户设置环境变量 `DBDRAFT_PASSWORD_<连接标识>`（变量名见 `dbdraft info` 里的 passwordEnv）。',
    '`new --from-conn --project <旧项目>` 复制连接时，密码和仍有效的“允许命令行使用”一起复制，“允许 AI 使用”不复制。',
    '`diff` 只输出增量 DDL，不执行；其中的 DROP 语句只保留为注释。',
    '`query` 一次只执行一条只读语句（SELECT、SHOW、DESCRIBE、不带 ANALYZE 的 EXPLAIN 等），任何连接都不执行写语句和 DDL，并按只读会话执行；默认最多返回 1000 行，全部结果用 --out 导出到文件。每次执行都会记进项目的执行历史，标注“命令行”。',
    '输出默认是 JSON；出错时退出码不为 0，原因写在标准错误里。',
];

export const WORKFLOW = [
    '没有项目时用 `dbdraft new` 新建（空白、--from-ddl 或 --from-conn）；',
    '`dbdraft info` 看项目概况和哪些连接可用；',
    '用户用业务说法提到表时（如“会员”“下单记录”），先 `dbdraft search "<说法>"` 在库表地图里找表；',
    '`dbdraft table <表名>` 看完整的字段、类型、备注和索引；',
    '写 SQL 或改结构前先 `dbdraft rules` 看项目规范；',
    '要看真实数据时用 `dbdraft query "<只读 SQL>" --conn <连接名>`，先用 count 或 limit 控制行数，大量结果用 --out 导出；',
    '要确认真实库和设计是否一致，用 `dbdraft diff --conn <连接名>`，按输出的增量 DDL 由用户决定是否执行；',
    '需要建表脚本或文档时用 `dbdraft ddl`、`dbdraft dict --out <文件.docx>`；',
    '需要用户在界面里查看或授权时用 `dbdraft open` 打开项目。',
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

/** MCP 工具和对应的命令，Skill 和 AGENTS.md 里按这个对照写。 */
export const MCP_COMMAND_PAIRS: [string, string, string][] = [
    ['get_diagram_overview', 'info、tables', '项目概况和表清单'],
    ['search_schema', 'search', '按业务说法找表'],
    ['get_tables', 'table', '表的字段、类型、备注、索引、关系'],
    ['get_rules、search_memory', 'rules', '项目规范和长期记忆'],
    ['list_connections', 'info', '项目里的连接和本机是否可用'],
    ['get_db_schema', 'schema', '真实库的结构'],
    ['run_query', 'query', '执行一条只读查询'],
    ['explain_query', 'explain', '看执行计划，不执行语句'],
    ['export_query', 'query --out', '把查询的全部结果导出到文件'],
    ['compare_db', 'diff', '比较设计与真实库，给出增量 DDL'],
    ['export_ddl、export_dict', 'ddl、dict', '导出建表 DDL、Word 数据字典'],
    ['new_project', 'new', '新建项目'],
    ['open_project', 'open', '在 DBDraft 界面里打开项目'],
];

export const SKILL_VERSION_MARK = 'dbdraft-skill-version';

/** 装到 Agent 工具里的 Skill（SKILL.md）。from 为 plugin 时是仓库里 Cursor 插件包自带的那份。 */
export const renderSkill = (version: string, from: 'app' | 'plugin' = 'app') =>
    [
        '---',
        'name: dbdraft',
        'description: 读取和查询 DBDraft 数据库设计项目（.dbm 文件）：看表结构、按业务说法找表、看项目规范、在用户授权的连接上执行只读查询、导出数据或 DDL 或数据字典、比较设计与真实库、新建项目。用户提到数据库表结构、表设计、.dbm、DBDraft，或要查询、导出数据库里的数据时使用。',
        '---',
        '',
        `<!-- ${SKILL_VERSION_MARK}: ${version}（${from === 'plugin' ? 'DBDraft 插件包自带，随插件更新' : '由 DBDraft 生成，升级后会提示更新'}） -->`,
        '',
        '# DBDraft',
        '',
        'DBDraft 是数据库表结构设计工具。项目文件（`.dbm`）里有表结构设计、项目规范、库表地图（按业务整理的表目录）和数据库连接（不含密码）。',
        '',
        '## 找到项目',
        '',
        '1. 先看工作区里 `AGENTS.md` 的 DBDraft 段落（由 `dbdraft agent-init` 生成），里面写了项目文件、数据库类型、连接和业务域；',
        '2. 没有时在工作区里找 `.dbm` 文件；有多个时问用户用哪个；',
        '3. 都没有时问用户项目文件在哪里，或用 `new_project`（`dbdraft new`）新建。',
        '',
        '## 调用方式',
        '',
        '- 优先用 `dbdraft` MCP 服务的工具。每次调用都要传 `project`，写 `.dbm` 的绝对路径；`out` 等相对路径按项目文件所在的目录解析。',
        '- 没有 MCP 工具时在终端执行 `dbdraft <命令>`，加 `--project <项目.dbm>`，默认输出 JSON。找不到 `dbdraft` 命令时，请用户在 DBDraft 菜单“帮助 → 命令行与 Agent 工具”里安装到 PATH。',
        '- 详细参数用 `dbdraft guide` 或 `dbdraft <命令> --help` 查看。',
        '',
        '| MCP 工具 | 命令 | 作用 |',
        '| --- | --- | --- |',
        ...MCP_COMMAND_PAIRS.map(
            ([tool, cmd, what]) =>
                `| ${tool
                    .split('、')
                    .map((t) => `\`${t}\``)
                    .join('、')} | ${cmd
                    .split('、')
                    .map((c) => `\`${c}\``)
                    .join('、')} | ${what} |`
        ),
        '',
        '## 典型流程',
        '',
        '1. 看项目概况；用户用业务说法提到表时（如“会员”“下单记录”），先按业务说法找表，再看表的完整字段；',
        '2. 写 SQL 或讨论改结构前，先看项目规范；',
        '3. 要看真实数据时，先列出连接，选本机可用的连接执行只读查询；先用 count 或 limit 控制行数，大量结果导出到文件，把文件路径告诉用户；',
        '4. 要确认真实库和设计是否一致时比较，按输出的增量 DDL 由用户决定是否执行；',
        '5. 需要建表脚本或文档时导出 DDL、数据字典；需要用户在界面里查看或授权时打开项目。',
        '',
        '## 限制（不要尝试绕过）',
        '',
        '- 只能用用户在 DBDraft 里勾选过“允许命令行使用”、并在本机保存了密码的连接。连接不可用时，告诉用户去 DBDraft 的连接设置里授权或填写密码；不要向用户要密码，也不要把密码写进命令、环境变量或文件。',
        '- 任何连接都只执行只读语句，一次一条。需要写数据或改表结构时，给出 SQL 或修改建议，由用户在 DBDraft 或数据库客户端里处理。',
        '- 不能修改关系图；只有新建项目和加连接会写项目文件，项目正在 DBDraft 里打开时会被拒绝。',
        '- 导出到已有的文件要加 `force`（命令行 `--force`）才覆盖，覆盖前先问用户。',
        `- 命令行的退出码：${EXIT_CODES.map(([code, text]) => `${code} ${text}`).join('，')}；出错原因在标准错误里。`,
        '',
    ].join('\n');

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
        '## 连接配置文件',
        '',
        '`new --conn-file`、`conn add --conn-file` 读取手写的 `.ini` 文件，每段一个连接，段名就是连接名；以 `;` 或 `#` 开头的行是注释。不能写密码，密码在终端里输入或在 DBDraft 里填写。',
        '',
        '```ini',
        ...CONN_FILE_EXAMPLE,
        '```',
        '',
        '## MCP 服务',
        '',
        '`dbdraft mcp --project <项目.dbm>` 以 MCP 服务运行（标准输入输出）。工具和命令的对应关系：读设计用 `get_diagram_overview`、`get_tables`、`search_schema`、`search_memory`、`get_rules`（与 DBDraft 内置 AI 的同名工具相同）；连库用 `list_connections`、`get_db_schema`（schema）、`run_query`（query，默认最多 200 行、最多 1000 行）、`explain_query`（explain）、`export_query`（query --out）、`compare_db`（diff）；导出用 `export_ddl`（ddl）、`export_dict`（dict）；`new_project`（new）、`open_project`（open）。每个工具都可以传 `project` 换成别的项目；启动时不写 `--project`（装到 Agent 工具时就是这样）则每次调用都要传。限制与命令相同；不能修改关系图，也不能加连接（需要在终端输入密码）。',
        '',
        '```json',
        '{ "mcpServers": { "dbdraft": { "command": "dbdraft", "args": ["mcp", "--project", "D:/项目/订单.dbm"] } } }',
        '```',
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
