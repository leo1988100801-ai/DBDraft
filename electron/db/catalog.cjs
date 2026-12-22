// 对象树：按层读取库、模式、表、视图、函数、字段、索引，以及对象的建表语句。
// 每个连接（和库）一个专用会话，展开节点时复用；同一会话上的请求排队执行。
const { runInTab } = require('./sessions.cjs');
const { explainAuthError } = require('./connection.cjs');

const isPg = (type) => type === 'postgresql' || type === 'cockroachdb';
const isMy = (type) => type === 'mysql' || type === 'mariadb';

const doubleQuoted = (type) => isPg(type) || type === 'sqlite';

// 字符串字面量：MySQL 和 ClickHouse 里反斜杠是转义符。
function literal(type, value) {
    let text = String(value ?? '');
    if (!doubleQuoted(type)) text = text.replace(/\\/g, '\\\\');
    return `'${text.replace(/'/g, "''")}'`;
}

function ident(type, name) {
    const text = String(name ?? '');
    return doubleQuoted(type)
        ? `"${text.replace(/"/g, '""')}"`
        : `\`${text.replace(/`/g, '``')}\``;
}

const qualified = (type, ...parts) =>
    parts
        .filter((p) => p !== undefined && p !== null && p !== '')
        .map((p) => ident(type, p))
        .join('.');

const num = (value) => {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
};

const text = (value) =>
    value === null || value === undefined || value === ''
        ? undefined
        : String(value);

const PG_SYSTEM_SCHEMAS = [
    'pg_catalog',
    'information_schema',
    'crdb_internal',
    'pg_extension',
];
const MY_SYSTEM_DATABASES = [
    'information_schema',
    'performance_schema',
    'mysql',
    'sys',
];
const CH_SYSTEM_DATABASES = [
    'system',
    'INFORMATION_SCHEMA',
    'information_schema',
];

const rowsOf = async (session, sql) =>
    (await session.query(sql))[0]?.rows ?? [];

// ---- PostgreSQL / CockroachDB ----

const pgRelation = (type, schema, name) =>
    `(SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ${literal(type, schema)} AND c.relname = ${literal(type, name)})`;

const pg = {
    async databases(session) {
        const rows = await rowsOf(
            session,
            'SELECT datname FROM pg_database WHERE NOT datistemplate AND datallowconn ORDER BY datname'
        );
        return rows.map(([name]) => ({ kind: 'database', name }));
    },
    async schemas(session, type) {
        const rows = await rowsOf(
            session,
            `SELECT nspname FROM pg_namespace
             WHERE nspname NOT IN (${PG_SYSTEM_SCHEMAS.map((s) => literal(type, s)).join(', ')})
               AND nspname NOT LIKE 'pg\\_toast%' AND nspname NOT LIKE 'pg\\_temp%'
             ORDER BY nspname`
        );
        return rows.map(([name]) => ({ kind: 'schema', name }));
    },
    async objects(session, type, { schema }) {
        const relations = await rowsOf(
            session,
            `SELECT c.relname,
                    CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materializedView' ELSE 'table' END,
                    obj_description(c.oid, 'pg_class'),
                    c.reltuples::bigint
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = ${literal(type, schema)} AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
               AND NOT EXISTS (SELECT 1 FROM pg_inherits i WHERE i.inhrelid = c.oid)
             ORDER BY c.relname`
        );
        const items = relations.map(([name, kind, comment, rows]) => ({
            kind,
            name,
            comment: text(comment),
            rows: kind === 'table' ? num(rows) : undefined,
        }));
        // 函数列表：扩展自带的不列；老版本或 CockroachDB 不支持时只列表和视图。
        const functions = await rowsOf(
            session,
            `SELECT p.oid::text, p.proname, pg_get_function_identity_arguments(p.oid),
                    CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname = ${literal(type, schema)} AND p.prokind IN ('f', 'p')
               AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
             ORDER BY p.proname`
        ).catch(() => []);
        for (const [oid, name, args, kind] of functions) {
            items.push({ kind, name, detail: `(${args ?? ''})`, oid });
        }
        return items;
    },
    async tableChildren(session, type, { schema, name }) {
        const rel = pgRelation(type, schema, name);
        const columns = await rowsOf(
            session,
            `SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull,
                    col_description(a.attrelid, a.attnum),
                    a.attnum = ANY (COALESCE((SELECT conkey FROM pg_constraint WHERE conrelid = a.attrelid AND contype = 'p' LIMIT 1), '{}'))
             FROM pg_attribute a
             WHERE a.attrelid = ${rel} AND a.attnum > 0 AND NOT a.attisdropped
             ORDER BY a.attnum`
        );
        const indexes = await rowsOf(
            session,
            `SELECT i.relname, x.indisunique, x.indisprimary, pg_get_indexdef(x.indexrelid)
             FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
             WHERE x.indrelid = ${rel}
             ORDER BY x.indisprimary DESC, i.relname`
        ).catch(() => []);
        return [
            ...columns.map(([col, dataType, notNull, comment, pk]) => ({
                kind: 'column',
                name: col,
                detail: dataType,
                notNull: !!notNull,
                primaryKey: !!pk,
                comment: text(comment),
            })),
            ...indexes.map(([idx, unique, primary, def]) => ({
                kind: 'index',
                name: idx,
                unique: !!unique,
                primaryKey: !!primary,
                detail: indexColumns(def),
            })),
        ];
    },
    async ddl(session, type, item) {
        if (type === 'cockroachdb') {
            const target = qualified(type, item.schema, item.name);
            const rows = await rowsOf(session, `SHOW CREATE ${target}`);
            return String(rows[0]?.[1] ?? '');
        }
        if (item.kind === 'function' || item.kind === 'procedure') {
            const oid = String(item.oid ?? '');
            if (!/^\d+$/.test(oid)) throw new Error('缺少函数编号');
            const rows = await rowsOf(
                session,
                `SELECT pg_get_functiondef(${oid}::oid)`
            );
            return String(rows[0]?.[0] ?? '');
        }
        const rel = pgRelation(type, item.schema, item.name);
        const target = qualified(type, item.schema, item.name);
        if (item.kind === 'view' || item.kind === 'materializedView') {
            const rows = await rowsOf(
                session,
                `SELECT pg_get_viewdef(${rel}, true)`
            );
            const body = String(rows[0]?.[0] ?? '').trim();
            return item.kind === 'view'
                ? `CREATE OR REPLACE VIEW ${target} AS\n${body}`
                : `CREATE MATERIALIZED VIEW ${target} AS\n${body}`;
        }
        return pgTableDdl(session, type, item, rel, target);
    },
};

// 索引定义里括号中的部分，如 "(user_id, created_at)"。
function indexColumns(def) {
    const match = /\((.*)\)/s.exec(String(def ?? ''));
    return match ? `(${match[1]})` : undefined;
}

async function pgTableDdl(session, type, item, rel, target) {
    const columns = await rowsOf(
        session,
        `SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull,
                pg_get_expr(d.adbin, d.adrelid), a.attidentity, a.attgenerated,
                col_description(a.attrelid, a.attnum)
         FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
         WHERE a.attrelid = ${rel} AND a.attnum > 0 AND NOT a.attisdropped
         ORDER BY a.attnum`
    );
    if (!columns.length) throw new Error('没有找到这张表');
    const constraints = await rowsOf(
        session,
        `SELECT conname, pg_get_constraintdef(oid, true) FROM pg_constraint
         WHERE conrelid = ${rel} AND contype IN ('p', 'u', 'f', 'c', 'x')
         ORDER BY CASE contype WHEN 'p' THEN 0 WHEN 'u' THEN 1 WHEN 'c' THEN 2 ELSE 3 END, conname`
    );
    const indexes = await rowsOf(
        session,
        `SELECT pg_get_indexdef(x.indexrelid) FROM pg_index x
         WHERE x.indrelid = ${rel}
           AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = x.indexrelid AND c.conrelid = x.indrelid)
         ORDER BY 1`
    );
    const comment = await rowsOf(
        session,
        `SELECT obj_description(${rel}, 'pg_class')`
    );
    const lines = columns.map(
        ([name, dataType, notNull, def, identity, generated]) => {
            let line = `    ${ident(type, name)} ${dataType}`;
            if (generated === 's')
                line += ` GENERATED ALWAYS AS (${def}) STORED`;
            else if (identity === 'a') line += ' GENERATED ALWAYS AS IDENTITY';
            else if (identity === 'd')
                line += ' GENERATED BY DEFAULT AS IDENTITY';
            else if (def !== null && def !== undefined)
                line += ` DEFAULT ${def}`;
            if (notNull) line += ' NOT NULL';
            return line;
        }
    );
    for (const [name, def] of constraints) {
        lines.push(`    CONSTRAINT ${ident(type, name)} ${def}`);
    }
    const parts = [`CREATE TABLE ${target} (\n${lines.join(',\n')}\n);`];
    for (const [def] of indexes) parts.push(`${def};`);
    const tableComment = text(comment[0]?.[0]);
    if (tableComment) {
        parts.push(
            `COMMENT ON TABLE ${target} IS ${literal(type, tableComment)};`
        );
    }
    for (const [name, , , , , , colComment] of columns) {
        if (text(colComment)) {
            parts.push(
                `COMMENT ON COLUMN ${target}.${ident(type, name)} IS ${literal(type, colComment)};`
            );
        }
    }
    return parts.join('\n\n');
}

// ---- MySQL / MariaDB ----

const my = {
    async databases(session) {
        const rows = await rowsOf(session, 'SHOW DATABASES');
        return rows
            .map(([name]) => String(name))
            .filter((name) => !MY_SYSTEM_DATABASES.includes(name.toLowerCase()))
            .map((name) => ({ kind: 'database', name }));
    },
    async objects(session, type, { database }) {
        const db = literal(type, database);
        const tables = await rowsOf(
            session,
            `SELECT TABLE_NAME, TABLE_TYPE, TABLE_COMMENT, TABLE_ROWS FROM information_schema.TABLES
             WHERE TABLE_SCHEMA = ${db} ORDER BY TABLE_NAME`
        );
        const routines = await rowsOf(
            session,
            `SELECT ROUTINE_NAME, ROUTINE_TYPE FROM information_schema.ROUTINES
             WHERE ROUTINE_SCHEMA = ${db} ORDER BY ROUTINE_NAME`
        ).catch(() => []);
        return [
            ...tables.map(([name, tableType, comment, rows]) => {
                const view = /VIEW/i.test(String(tableType));
                return {
                    kind: view ? 'view' : 'table',
                    name,
                    comment: view ? undefined : text(comment),
                    rows: view ? undefined : num(rows),
                };
            }),
            ...routines.map(([name, routineType]) => ({
                kind: /PROCEDURE/i.test(String(routineType))
                    ? 'procedure'
                    : 'function',
                name,
            })),
        ];
    },
    async tableChildren(session, type, { database, name }) {
        const where = `TABLE_SCHEMA = ${literal(type, database)} AND TABLE_NAME = ${literal(type, name)}`;
        const columns = await rowsOf(
            session,
            `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_COMMENT, COLUMN_KEY
             FROM information_schema.COLUMNS WHERE ${where} ORDER BY ORDINAL_POSITION`
        );
        const indexes = await rowsOf(
            session,
            `SELECT INDEX_NAME, MIN(NON_UNIQUE), GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX SEPARATOR ', ')
             FROM information_schema.STATISTICS WHERE ${where}
             GROUP BY INDEX_NAME ORDER BY INDEX_NAME = 'PRIMARY' DESC, INDEX_NAME`
        );
        return [
            ...columns.map(([col, dataType, nullable, comment, key]) => ({
                kind: 'column',
                name: col,
                detail: dataType,
                notNull: nullable === 'NO',
                primaryKey: key === 'PRI',
                comment: text(comment),
            })),
            ...indexes.map(([idx, nonUnique, cols]) => ({
                kind: 'index',
                name: idx,
                unique: Number(nonUnique) === 0,
                primaryKey: idx === 'PRIMARY',
                detail: `(${cols})`,
            })),
        ];
    },
    async ddl(session, type, item) {
        const target = qualified(type, item.database, item.name);
        const what =
            item.kind === 'view'
                ? 'VIEW'
                : item.kind === 'procedure'
                  ? 'PROCEDURE'
                  : item.kind === 'function'
                    ? 'FUNCTION'
                    : 'TABLE';
        const rows = await rowsOf(session, `SHOW CREATE ${what} ${target}`);
        // 表和视图在第 2 列，函数和存储过程在第 3 列。
        const column = what === 'PROCEDURE' || what === 'FUNCTION' ? 2 : 1;
        return String(rows[0]?.[column] ?? '');
    },
};

// ---- ClickHouse ----

const CH_KIND = {
    View: 'view',
    MaterializedView: 'materializedView',
    LiveView: 'view',
    WindowView: 'view',
    Dictionary: 'dictionary',
};

const ch = {
    async databases(session, type) {
        const rows = await rowsOf(
            session,
            `SELECT name FROM system.databases
             WHERE name NOT IN (${CH_SYSTEM_DATABASES.map((d) => literal(type, d)).join(', ')})
             ORDER BY name`
        );
        return rows.map(([name]) => ({ kind: 'database', name }));
    },
    async objects(session, type, { database }) {
        const rows = await rowsOf(
            session,
            `SELECT name, engine, comment, total_rows, sorting_key, partition_key
             FROM system.tables
             WHERE database = ${literal(type, database)} AND NOT is_temporary
             ORDER BY name`
        );
        return rows.map(
            ([name, engine, comment, total, sorting, partition]) => {
                const kind = CH_KIND[engine] ?? 'table';
                return {
                    kind,
                    name,
                    detail: kind === 'table' ? text(engine) : undefined,
                    comment: text(comment),
                    rows: kind === 'table' ? num(total) : undefined,
                    sortingKey: kind === 'table' ? text(sorting) : undefined,
                    partitionKey:
                        kind === 'table' ? text(partition) : undefined,
                };
            }
        );
    },
    async tableChildren(session, type, { database, name }) {
        const where = `database = ${literal(type, database)} AND table = ${literal(type, name)}`;
        const columns = await rowsOf(
            session,
            `SELECT name, type, comment, is_in_primary_key FROM system.columns
             WHERE ${where} ORDER BY position`
        );
        const keys = await rowsOf(
            session,
            `SELECT sorting_key, primary_key FROM system.tables
             WHERE database = ${literal(type, database)} AND name = ${literal(type, name)}`
        );
        const skipping = await rowsOf(
            session,
            `SELECT name, type_full, expr FROM system.data_skipping_indices WHERE ${where} ORDER BY name`
        ).catch(() => []);
        const [sorting, primary] = keys[0] ?? [];
        return [
            ...columns.map(([col, dataType, comment, pk]) => ({
                kind: 'column',
                name: col,
                detail: dataType,
                notNull: !/^Nullable\(/.test(String(dataType)),
                primaryKey: Number(pk) === 1,
                comment: text(comment),
            })),
            ...(text(sorting)
                ? [
                      {
                          kind: 'index',
                          name: 'ORDER BY',
                          detail: `(${sorting})`,
                          primaryKey: sorting === primary,
                      },
                  ]
                : []),
            ...(text(primary) && primary !== sorting
                ? [
                      {
                          kind: 'index',
                          name: 'PRIMARY KEY',
                          detail: `(${primary})`,
                          primaryKey: true,
                      },
                  ]
                : []),
            ...skipping.map(([idx, indexType, expr]) => ({
                kind: 'index',
                name: idx,
                detail: `${indexType} (${expr})`,
            })),
        ];
    },
    async ddl(session, type, item) {
        const what = item.kind === 'dictionary' ? 'DICTIONARY' : 'TABLE';
        const rows = await rowsOf(
            session,
            `SHOW CREATE ${what} ${qualified(type, item.database, item.name)}`
        );
        return String(rows[0]?.[0] ?? '');
    },
};

// ---- SQLite ----
// 只有一个库 main；表、视图、索引、触发器的定义都在 sqlite_schema 里。

const lite = {
    async databases() {
        return [{ kind: 'database', name: 'main' }];
    },
    async objects(session) {
        const rows = await rowsOf(
            session,
            `SELECT name, type FROM sqlite_schema
             WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
             ORDER BY name`
        );
        return rows.map(([name, objectType]) => ({
            kind: objectType === 'view' ? 'view' : 'table',
            name,
        }));
    },
    async tableChildren(session, type, { name }) {
        const table = literal(type, name);
        const columns = await rowsOf(
            session,
            `SELECT name, type, "notnull", pk FROM pragma_table_info(${table}) ORDER BY cid`
        );
        const indexes = await rowsOf(
            session,
            `SELECT il.name, il."unique", il.origin,
                    (SELECT group_concat(ii.name, ', ') FROM pragma_index_info(il.name) ii)
             FROM pragma_index_list(${table}) il ORDER BY il.origin = 'pk' DESC, il.name`
        );
        const pkColumns = columns.filter(([, , , pk]) => Number(pk) > 0);
        // INTEGER PRIMARY KEY 是 rowid 的别名，不出现在索引列表里，单独补一项。
        const rowidPk =
            pkColumns.length > 0 &&
            !indexes.some(([, , origin]) => origin === 'pk');
        return [
            ...columns.map(([col, dataType, notNull, pk]) => ({
                kind: 'column',
                name: col,
                detail: text(dataType),
                notNull: Number(notNull) === 1 || Number(pk) > 0,
                primaryKey: Number(pk) > 0,
            })),
            ...(rowidPk
                ? [
                      {
                          kind: 'index',
                          name: 'PRIMARY KEY',
                          unique: true,
                          primaryKey: true,
                          detail: `(${pkColumns
                              .sort((a, b) => Number(a[3]) - Number(b[3]))
                              .map(([col]) => col)
                              .join(', ')})`,
                      },
                  ]
                : []),
            ...indexes.map(([idx, unique, origin, cols]) => ({
                kind: 'index',
                name: idx,
                unique: Number(unique) === 1,
                primaryKey: origin === 'pk',
                detail: `(${cols ?? ''})`,
            })),
        ];
    },
    async ddl(session, type, item) {
        const rows = await rowsOf(
            session,
            `SELECT type, sql FROM sqlite_schema
             WHERE sql IS NOT NULL AND (name = ${literal(type, item.name)} OR
                   (type IN ('index', 'trigger') AND tbl_name = ${literal(type, item.name)}))
             ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'view' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, name`
        );
        return rows.map(([, sql]) => `${String(sql).trim()};`).join('\n\n');
    },
};

const dialectFor = (type) =>
    isPg(type)
        ? pg
        : isMy(type)
          ? my
          : type === 'clickhouse'
            ? ch
            : type === 'sqlite'
              ? lite
              : null;

// 同一会话上的请求排队：展开几个节点时不会因“该标签正在执行”而失败。
const queues = new Map();
function enqueue(key, task) {
    const previous = queues.get(key) ?? Promise.resolve();
    const run = previous.catch(() => {}).then(task);
    const tail = run.catch(() => {});
    queues.set(key, tail);
    tail.then(() => {
        if (queues.get(key) === tail) queues.delete(key);
    });
    return run;
}

// PostgreSQL 一个连接只能看一个库，浏览别的库时换库名另开会话。
function sessionTarget({ owner, databaseType, connection, database }) {
    const targetDb =
        isPg(databaseType) && database ? database : connection?.database;
    const conn = { ...connection, database: targetDb };
    const tabId = `catalog:${connection?.ref?.id ?? connection?.host ?? ''}:${targetDb ?? ''}`;
    return { owner, tabId, databaseType, connection: conn };
}

function onCatalogSession(request, run) {
    const dialect = dialectFor(request.databaseType);
    if (!dialect)
        throw new Error(`不支持直连的数据库类型：${request.databaseType}`);
    const tab = sessionTarget(request);
    return enqueue(`${tab.owner}/${tab.tabId}`, () =>
        runInTab(tab, (session) => run(dialect, session)).catch((error) => {
            throw explainAuthError(error);
        })
    );
}

// node：{ kind: 'connection' } | { kind: 'database', database } | { kind: 'schema', database, schema }
//      | { kind: 'table' | 'view' | 'materializedView', database, schema?, name }
async function listChildren({ owner, databaseType, connection, node }) {
    const kind = node?.kind;
    const database = node?.database;
    return onCatalogSession(
        { owner, databaseType, connection, database },
        async (dialect, session) => {
            const type = databaseType;
            if (kind === 'connection') return dialect.databases(session, type);
            if (kind === 'database') {
                return isPg(type)
                    ? dialect.schemas(session, type)
                    : dialect.objects(session, type, { database });
            }
            if (kind === 'schema')
                return dialect.objects(session, type, { schema: node.schema });
            if (
                kind === 'table' ||
                kind === 'view' ||
                kind === 'materializedView'
            ) {
                return dialect.tableChildren(session, type, {
                    database,
                    schema: node.schema,
                    name: node.name,
                });
            }
            throw new Error('不支持的节点类型');
        }
    );
}

const DDL_KINDS = new Set([
    'table',
    'view',
    'materializedView',
    'function',
    'procedure',
    'dictionary',
]);

async function objectDdl({ owner, databaseType, connection, item }) {
    if (!DDL_KINDS.has(item?.kind)) throw new Error('该对象没有建表语句');
    return onCatalogSession(
        { owner, databaseType, connection, database: item.database },
        (dialect, session) => dialect.ddl(session, databaseType, item)
    );
}

module.exports = { listChildren, objectDdl, literal, ident, qualified };
