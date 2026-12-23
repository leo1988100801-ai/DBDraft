import type * as Monaco from 'monaco-editor';
import { DatabaseType } from '@/lib/domain/database-type';
import type { CatalogItem, CatalogRef } from '@/lib/desktop/desktop-bridge';
import type { ConnectionProfile } from '@/lib/desktop/connection-profiles';
import { loadCatalog } from './catalog-store';
import { oracleDefaultSchema, oracleName, quoteIdent } from './sql-ident';
import { statementRanges } from './sql-statements';

// SQL 编辑器的补全：表名、视图名来自对象树缓存（没读过就现读），
// 输入“表名.”或“别名.”后提示字段，输入“模式.”（MySQL、ClickHouse 为“库.”）后提示其中的对象。

export interface CompletionContext {
    databaseType: DatabaseType;
    profile: ConnectionProfile;
    /** 标签选的库，没有时用连接的默认库。 */
    database?: string;
}

export interface TableRef {
    /** 写在语句里的各段名字（已去引号），如 ["public", "users"]。 */
    parts: string[];
    alias?: string;
}

const NOT_ALIAS = new Set(
    `where on using join left right inner outer full cross natural group order limit offset having union
except intersect window set values select as and or final prewhere sample settings format array global any
all asof semi anti partition into returning lateral when then else end`
        .split(/\s+/)
        .filter(Boolean)
);

const KEYWORDS =
    `SELECT FROM WHERE AND OR NOT IN IS NULL LIKE BETWEEN EXISTS AS ON JOIN LEFT RIGHT INNER FULL CROSS
OUTER GROUP BY ORDER ASC DESC HAVING LIMIT OFFSET DISTINCT UNION ALL CASE WHEN THEN ELSE END INSERT INTO VALUES
UPDATE SET DELETE CREATE TABLE VIEW INDEX DROP ALTER ADD COLUMN PRIMARY KEY DEFAULT WITH EXPLAIN SHOW COUNT SUM
AVG MIN MAX CAST COALESCE`
        .split(/\s+/)
        .filter(Boolean);

const DIALECT_KEYWORDS: Partial<Record<DatabaseType, string[]>> = {
    [DatabaseType.POSTGRESQL]: ['ILIKE', 'RETURNING', 'LATERAL', 'SCHEMA'],
    [DatabaseType.COCKROACHDB]: ['ILIKE', 'RETURNING', 'LATERAL', 'SCHEMA'],
    [DatabaseType.CLICKHOUSE]: [
        'FINAL',
        'PREWHERE',
        'SAMPLE',
        'SETTINGS',
        'FORMAT',
        'ARRAY JOIN',
        'GLOBAL',
        'ENGINE',
    ],
    [DatabaseType.MYSQL]: ['DESCRIBE', 'DATABASES', 'TABLES'],
    [DatabaseType.MARIADB]: ['DESCRIBE', 'DATABASES', 'TABLES'],
    [DatabaseType.SQLITE]: ['PRAGMA', 'RETURNING', 'VACUUM', 'ATTACH'],
    [DatabaseType.SQL_SERVER]: [
        'TOP',
        'NOLOCK',
        'OUTPUT',
        'MERGE',
        'GO',
        'EXEC',
        'DECLARE',
        'OFFSET',
        'FETCH NEXT',
    ],
    [DatabaseType.ORACLE]: [
        'FETCH FIRST',
        'ROWS ONLY',
        'ROWNUM',
        'DUAL',
        'MERGE',
        'CONNECT BY',
        'START WITH',
        'NVL',
        'DECODE',
        'SYSDATE',
        'SYSTIMESTAMP',
        'TO_CHAR',
        'TO_DATE',
        'DECLARE',
        'BEGIN',
        'COMMIT',
        'ROLLBACK',
    ],
};

// 有模式这一层的数据库，表名可以写“模式.表”或“库.模式.表”。
const hasSchemas = (type: DatabaseType) =>
    type === DatabaseType.POSTGRESQL ||
    type === DatabaseType.COCKROACHDB ||
    type === DatabaseType.SQL_SERVER;

const defaultSchema = (type: DatabaseType) =>
    type === DatabaseType.SQL_SERVER ? 'dbo' : 'public';

const NAME = String.raw`(?:"(?:[^"]|"")+"|\x60(?:[^\x60]|\x60\x60)+\x60|\[(?:[^\]]|\]\])+\]|[\p{L}_][\p{L}\p{N}_$]*)`;
const unquote = (part: string) =>
    part.startsWith('"')
        ? part.slice(1, -1).replace(/""/g, '"')
        : part.startsWith('`')
          ? part.slice(1, -1).replace(/``/g, '`')
          : part.startsWith('[')
            ? part.slice(1, -1).replace(/]]/g, ']')
            : part;
const splitName = (text: string) =>
    (text.match(new RegExp(NAME, 'gu')) ?? []).map(unquote);

// 把字符串和注释换成等长空白，避免里面的“from x”被当成表。
const blankLiterals = (sql: string) =>
    sql.replace(/'(?:[^'\\]|\\.|'')*'?|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g, (m) =>
        m.replace(/[^\n]/g, ' ')
    );

/** 语句里 FROM、JOIN、UPDATE、INTO 后面的表和别名。 */
export const referencedTables = (statement: string): TableRef[] => {
    const text = blankLiterals(statement);
    const pattern = new RegExp(
        String.raw`\b(?:from|join|update|into)\s+(${NAME}(?:\s*\.\s*${NAME}){0,2})(?:\s+(?:as\s+)?(${NAME}))?`,
        'giu'
    );
    const refs: TableRef[] = [];
    for (const match of text.matchAll(pattern)) {
        const parts = splitName(match[1]);
        const alias = match[2] ? unquote(match[2]) : undefined;
        const validAlias =
            alias && !NOT_ALIAS.has(alias.toLowerCase()) ? alias : undefined;
        refs.push({ parts, ...(validAlias ? { alias: validAlias } : {}) });
        // FROM a, b 的逗号写法
        const rest = text.slice((match.index ?? 0) + match[0].length);
        const more = new RegExp(
            String.raw`^\s*,\s*(${NAME}(?:\s*\.\s*${NAME}){0,2})(?:\s+(?:as\s+)?(${NAME}))?`,
            'iu'
        ).exec(rest);
        if (more) {
            const moreAlias = more[2] ? unquote(more[2]) : undefined;
            refs.push({
                parts: splitName(more[1]),
                ...(moreAlias && !NOT_ALIAS.has(moreAlias.toLowerCase())
                    ? { alias: moreAlias }
                    : {}),
            });
        }
    }
    return refs;
};

/** 光标前紧挨着的“a.b.”限定名（已去引号），没有时为空数组。 */
export const qualifierBefore = (textBeforeCursor: string): string[] => {
    const match = new RegExp(
        String.raw`((?:${NAME}\s*\.\s*)+)[\p{L}\p{N}_$]*$`,
        'u'
    ).exec(textBeforeCursor);
    return match ? splitName(match[1]) : [];
};

const contexts = new Map<string, CompletionContext>();

/** 编辑器的模型（按 uri）对应哪个连接；换连接时重新设置。 */
export const setCompletionContext = (
    uri: string,
    context: CompletionContext | undefined
) => {
    if (context) contexts.set(uri, context);
    else contexts.delete(uri);
};

const WAIT_MS = 2000;

const load = async (context: CompletionContext, node: CatalogRef) => {
    const entry = await Promise.race([
        loadCatalog(context.databaseType, context.profile, node),
        new Promise<null>((resolve) =>
            setTimeout(() => resolve(null), WAIT_MS)
        ),
    ]);
    return entry?.status === 'ready' ? entry.items : [];
};

const defaultDatabase = (context: CompletionContext) =>
    context.databaseType === DatabaseType.ORACLE
        ? oracleDefaultSchema(context.profile.user)
        : (context.database ?? context.profile.database ?? '');

/** 默认的对象容器：PostgreSQL 是当前库的 public 模式，SQL Server 是 dbo 模式，Oracle 是登录用户的模式，其他是当前库。 */
const container = (context: CompletionContext, first?: string): CatalogRef =>
    hasSchemas(context.databaseType)
        ? {
              kind: 'schema',
              database: defaultDatabase(context),
              schema: first ?? defaultSchema(context.databaseType),
          }
        : {
              kind: 'database',
              database:
                  first === undefined
                      ? defaultDatabase(context)
                      : context.databaseType === DatabaseType.ORACLE
                        ? oracleName(first)
                        : first,
          };

const RELATIONS = new Set(['table', 'view', 'materializedView', 'dictionary']);

// 表的“容器 + 名字”：一段是默认容器里的表，两段是“模式.表”或“库.表”，三段是“库.模式.表”。
const tableLocation = (context: CompletionContext, parts: string[]) => {
    const name = parts[parts.length - 1];
    if (parts.length >= 3 && hasSchemas(context.databaseType)) {
        return { node: container(context, parts[parts.length - 2]), name };
    }
    return {
        node: container(context, parts.length >= 2 ? parts[0] : undefined),
        name,
    };
};

const columnsOf = async (context: CompletionContext, parts: string[]) => {
    const { node, name } = tableLocation(context, parts);
    const objects = await load(context, node);
    const lower = name.toLowerCase();
    const object =
        objects.find((o) => RELATIONS.has(o.kind) && o.name === name) ??
        objects.find(
            (o) => RELATIONS.has(o.kind) && o.name.toLowerCase() === lower
        );
    if (!object) return [];
    const children = await load(context, {
        kind: object.kind,
        database: node.database,
        schema: node.schema,
        name: object.name,
    });
    return children.filter((c) => c.kind === 'column');
};

export const registerSqlCompletion = (monaco: typeof Monaco) => {
    const { CompletionItemKind } = monaco.languages;
    const kindOf = (item: CatalogItem) =>
        item.kind === 'column'
            ? CompletionItemKind.Field
            : item.kind === 'function' || item.kind === 'procedure'
              ? CompletionItemKind.Function
              : item.kind === 'view' || item.kind === 'materializedView'
                ? CompletionItemKind.Interface
                : item.kind === 'database' || item.kind === 'schema'
                  ? CompletionItemKind.Module
                  : CompletionItemKind.Struct;
    const label: Partial<Record<CatalogItem['kind'], string>> = {
        table: '表',
        view: '视图',
        materializedView: '物化视图',
        dictionary: '字典',
        function: '函数',
        procedure: '存储过程',
        schema: '模式',
        database: '库',
    };

    return monaco.languages.registerCompletionItemProvider('sql', {
        triggerCharacters: ['.'],
        provideCompletionItems: async (model, position) => {
            const context = contexts.get(model.uri.toString());
            if (!context) return { suggestions: [] };
            const type = context.databaseType;
            const text = model.getValue();
            const offset = model.getOffsetAt(position);
            const ranges = statementRanges(text, type);
            const current =
                ranges.find((r) => offset >= r.start && offset <= r.end + 1) ??
                null;
            const statement = current
                ? text.slice(current.start, Math.max(current.end, offset))
                : '';
            const before = current
                ? text.slice(current.start, offset)
                : (text.slice(0, offset).split(/;/).pop() ?? '');
            const word = model.getWordUntilPosition(position);
            const range = {
                startLineNumber: position.lineNumber,
                endLineNumber: position.lineNumber,
                startColumn: word.startColumn,
                endColumn: word.endColumn,
            };
            const make = (
                item: CatalogItem,
                detail?: string
            ): Monaco.languages.CompletionItem => ({
                label: {
                    label: item.name,
                    description:
                        detail ??
                        (item.kind === 'column'
                            ? item.detail
                            : label[item.kind]),
                },
                kind: kindOf(item),
                insertText: quoteIdent(type, item.name),
                filterText: item.name,
                sortText: `${item.kind === 'column' ? 0 : 1}${item.name}`,
                detail: item.comment,
                range,
            });

            const tables = referencedTables(statement);
            const qualifier = qualifierBefore(before);
            if (qualifier.length) {
                const last = qualifier[qualifier.length - 1].toLowerCase();
                const byAlias =
                    qualifier.length === 1
                        ? tables.find(
                              (t) =>
                                  t.alias?.toLowerCase() === last ||
                                  t.parts[t.parts.length - 1].toLowerCase() ===
                                      last
                          )
                        : undefined;
                const parts = byAlias?.parts ?? qualifier;
                const columns = await columnsOf(context, parts);
                if (columns.length) {
                    return { suggestions: columns.map((c) => make(c)) };
                }
                // 不是表：当作模式（PostgreSQL）或库，列出其中的对象。
                const objects = await load(
                    context,
                    container(context, qualifier[qualifier.length - 1])
                );
                return {
                    suggestions: objects
                        .filter((o) => RELATIONS.has(o.kind))
                        .map((o) => make(o)),
                };
            }

            const [objects, containers, ...columnLists] = await Promise.all([
                load(context, container(context)),
                hasSchemas(type)
                    ? load(context, {
                          kind: 'database',
                          database: defaultDatabase(context),
                      })
                    : load(context, { kind: 'connection' }),
                ...tables.slice(0, 5).map((t) => columnsOf(context, t.parts)),
            ]);
            const seen = new Set<string>();
            const columns = columnLists.flat().filter((c) => {
                if (seen.has(c.name)) return false;
                seen.add(c.name);
                return true;
            });
            const keywords = [
                ...KEYWORDS,
                ...(DIALECT_KEYWORDS[type] ?? []),
            ].map(
                (keyword): Monaco.languages.CompletionItem => ({
                    label: keyword,
                    kind: CompletionItemKind.Keyword,
                    insertText: keyword,
                    sortText: `3${keyword}`,
                    range,
                })
            );
            return {
                suggestions: [
                    ...columns.map((c) => make(c)),
                    ...objects.map((o) => make(o)),
                    ...containers.map((c) => ({
                        ...make(c),
                        sortText: `2${c.name}`,
                    })),
                    ...keywords,
                ],
            };
        },
    });
};

const registered = new WeakSet<object>();

/** 每个 Monaco 实例只注册一次。 */
export const ensureSqlCompletion = (monaco: typeof Monaco) => {
    if (registered.has(monaco)) return;
    registered.add(monaco);
    registerSqlCompletion(monaco);
};
