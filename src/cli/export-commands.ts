import { findTable } from '@/lib/ai/proposal';
import { hasCrossDialectSupport } from '@/lib/data/sql-export/cross-dialect';
import { exportBaseSQL } from '@/lib/data/sql-export/export-sql-script';
import { buildDictionary } from '@/lib/data-dictionary/dictionary-model';
import { buildDictionaryDocx } from '@/lib/data-dictionary/dictionary-docx';
import { databaseTypeToLabelMap } from '@/lib/databases';
import { DatabaseType } from '@/lib/domain/database-type';
import type { Diagram } from '@/lib/domain/diagram';
import { CliError, EXIT } from './args';
import type { CliCommand } from './commands';
import { byteLength, outputPath, str } from './util';

const FORCE = { name: 'force', description: '--out 的文件已存在时覆盖' };

/** 不经过 AI 就能导出的方言：本项目的数据库类型、通用 SQL，以及已支持的跨方言转换。 */
export const ddlDialects = (source: DatabaseType) =>
    Object.values(DatabaseType).filter(
        (target) =>
            target === source ||
            target === DatabaseType.GENERIC ||
            hasCrossDialectSupport(source, target)
    );

/** 只保留指定的表，以及两端都在其中的关系和依赖。 */
const pickTables = (diagram: Diagram, names: string[]) => {
    const all = diagram.tables ?? [];
    const missing: string[] = [];
    const tables = names.flatMap((name) => {
        const hit = findTable(all, name);
        if (!hit) missing.push(name);
        return hit ? [hit] : [];
    });
    const ids = new Set(tables.map((t) => t.id));
    return {
        missing,
        diagram: {
            ...diagram,
            tables,
            relationships: (diagram.relationships ?? []).filter(
                (r) => ids.has(r.sourceTableId) && ids.has(r.targetTableId)
            ),
            dependencies: (diagram.dependencies ?? []).filter(
                (d) => ids.has(d.tableId) && ids.has(d.dependentTableId)
            ),
        },
    };
};

export const ddl: CliCommand = {
    name: 'ddl',
    summary: '导出建表 DDL，与界面“导出 SQL”的结果相同（不经过 AI）',
    project: true,
    args: [
        {
            name: '表名',
            description: '只导出这些表；不写时导出全部',
            variadic: true,
        },
    ],
    options: [
        {
            name: 'dialect',
            value: '<方言>',
            description:
                '目标数据库，默认是项目的数据库类型；PostgreSQL 项目还可以导出为 mysql、mariadb、sql_server，任何项目都可以导出为 generic',
            choices: Object.values(DatabaseType),
        },
        {
            name: 'out',
            value: '<文件.sql>',
            description: '写到文件，不输出 SQL',
        },
        FORCE,
    ],
    output: '{ databaseType, dialect, tableCount, sql }；用 --out 时为 { file, dialect, tableCount, bytes }；--format table 时直接输出 SQL',
    examples: [
        'dbdraft ddl --project 订单.dbm',
        'dbdraft ddl orders order_item --format table',
        'dbdraft ddl --dialect mysql --out 建表.sql',
    ],
    run: ({ host, project, positionals, options }) => {
        const { diagram } = project().file;
        const source = diagram.databaseType;
        const dialect = (str(options.dialect) || source) as DatabaseType;
        const supported = ddlDialects(source);
        if (!supported.includes(dialect)) {
            throw new CliError(
                `${databaseTypeToLabelMap[source]} 项目不能直接导出为 ${dialect}（界面里需要经过 AI 转换），可选：${supported.join('、')}`,
                EXIT.USAGE
            );
        }
        const picked = positionals.length
            ? pickTables(diagram, positionals)
            : { diagram, missing: [] as string[] };
        if (picked.missing.length) {
            throw new CliError(
                `找不到表：${picked.missing.join('、')}。用 dbdraft tables 查看全部表`
            );
        }
        const file = outputPath(host, options);
        const tableCount = picked.diagram.tables?.length ?? 0;
        // 导出时会按外键对齐字段类型，用副本避免改到读进来的项目。
        const sql = exportBaseSQL({
            diagram: structuredClone(picked.diagram),
            targetDatabaseType: dialect,
        });
        if (file) {
            host.writeFile(file, sql);
            const data = { file, dialect, tableCount, bytes: byteLength(sql) };
            return {
                data,
                text: `已导出 ${tableCount} 张表的 DDL 到 ${file}`,
            };
        }
        return {
            data: { databaseType: source, dialect, tableCount, sql },
            text: sql,
        };
    },
};

export const dict: CliCommand = {
    name: 'dict',
    summary:
        '导出 Word 数据字典，与界面“导出数据字典”相同（不含 AI 生成的业务说明）',
    project: true,
    options: [
        {
            name: 'out',
            value: '<文件.docx>',
            description: '保存位置（必填）',
        },
        {
            name: 'group',
            value: '<分组>',
            description: '只导出这个分组；“未分组”表示没有分组的表',
        },
        { name: 'views', description: '包含视图' },
        { name: 'no-indexes', description: '不写索引' },
        { name: 'no-relations', description: '不写关联关系' },
        FORCE,
    ],
    output: '{ file, title, tableCount, groups, bytes }',
    examples: [
        'dbdraft dict --out 数据字典.docx --project 订单.dbm',
        'dbdraft dict --group 会员 --out 会员.docx',
    ],
    run: async ({ host, project, options }) => {
        const file = outputPath(host, options, '.docx');
        if (!file) {
            throw new CliError(
                '请用 --out 指定保存位置，如 --out 数据字典.docx',
                EXIT.USAGE
            );
        }
        const p = project().file;
        const group = str(options.group);
        const groups = buildDictionary(p.diagram, {
            includeViews: !!options.views,
            groupComments: p.ui?.tableGroups?.comments,
            ...(group ? { groups: [group === '未分组' ? null : group] } : {}),
        });
        const tableCount = groups.reduce((n, g) => n + g.tables.length, 0);
        if (!tableCount) {
            throw new CliError(
                group ? `分组「${group}」里没有表` : '项目里没有可以导出的表'
            );
        }
        const title = `${p.diagram.name || p.name} 数据字典`;
        const blob = await buildDictionaryDocx(groups, {
            title,
            databaseLabel: databaseTypeToLabelMap[p.diagram.databaseType],
            includeIndexes: !options['no-indexes'],
            includeRelations: !options['no-relations'],
        });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        host.writeFile(file, bytes);
        return {
            data: {
                file,
                title,
                tableCount,
                groups: groups.map((g) => g.name ?? '未分组'),
                bytes: bytes.length,
            },
            text: `已导出 ${tableCount} 张表的数据字典到 ${file}`,
        };
    },
};
