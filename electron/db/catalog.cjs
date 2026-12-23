// 对象树：按层读取库、模式、表、视图、函数、字段、索引，以及对象的建表语句。
// 每个连接（和库）一个专用会话，展开节点时复用；同一会话上的请求排队执行。
const { runInTab } = require('./sessions.cjs');
const { explainAuthError } = require('./connection.cjs');

const isPg = (type) => type === 'postgresql' || type === 'cockroachdb';
const isMy = (type) => type === 'mysql' || type === 'mariadb';
const isMs = (type) => type === 'sql_server';
// 有模式（schema）这一层、换库要另开会话的数据库。
const hasSchemas = (type) => isPg(type) || isMs(type);

const doubleQuoted = (type) =>
    isPg(type) || type === 'sqlite' || type === 'oracle';

// 字符串字面量：MySQL 和 ClickHouse 里反斜杠是转义符；SQL Server 用 N'...' 保留中文。
function literal(type, value) {
    let text = String(value ?? '');
    if (isMs(type)) return `N'${text.replace(/'/g, "''")}'`;
    if (!doubleQuoted(type)) text = text.replace(/\\/g, '\\\\');
    return `'${text.replace(/'/g, "''")}'`;
}

function ident(type, name) {
    const text = String(name ?? '');
    if (isMs(type)) return `[${text.replace(/]/g, ']]')}]`;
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

// ---- SQL Server ----
// 库、模式、对象三层；对象用 OBJECT_ID(N'[模式].[名字]') 定位。

const msObject = (type, schema, name) =>
    `OBJECT_ID(${literal(type, qualified(type, schema, name))})`;

function msTypeText(typeName, maxLength, precision, scale) {
    const t = String(typeName ?? '');
    const len = Number(maxLength);
    if (/^(var)?(char|binary)$/i.test(t))
        return `${t}(${len === -1 ? 'max' : len})`;
    if (/^n(var)?char$/i.test(t))
        return `${t}(${len === -1 ? 'max' : len / 2})`;
    if (/^(decimal|numeric)$/i.test(t)) return `${t}(${precision}, ${scale})`;
    if (/^(datetime2|time|datetimeoffset)$/i.test(t)) return `${t}(${scale})`;
    if (/^float$/i.test(t) && Number(precision) !== 53)
        return `${t}(${precision})`;
    return t;
}

const MS_KIND = {
    U: 'table',
    V: 'view',
    P: 'procedure',
    PC: 'procedure',
};

// 每个索引的键列（带 DESC）和包含列，按索引编号分组。
async function msIndexColumns(session, type, obj) {
    const rows = await rowsOf(
        session,
        `SELECT ic.index_id, c.name, ic.is_descending_key, ic.is_included_column
         FROM sys.index_columns ic
         JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
         WHERE ic.object_id = ${obj}
         ORDER BY ic.index_id, ic.is_included_column, ic.key_ordinal, ic.index_column_id`
    );
    const byIndex = new Map();
    for (const [id, col, desc, included] of rows) {
        const entry = byIndex.get(id) ?? { keys: [], include: [] };
        if (included) entry.include.push(ident(type, col));
        else entry.keys.push(`${ident(type, col)}${desc ? ' DESC' : ''}`);
        byIndex.set(id, entry);
    }
    return byIndex;
}

async function msIndexes(session, type, obj) {
    // 同一条连接上一次只能执行一个请求，依次读。
    const indexes = await rowsOf(
        session,
        `SELECT index_id, name, is_unique, is_primary_key, is_unique_constraint, type_desc, filter_definition
         FROM sys.indexes
         WHERE object_id = ${obj} AND type > 0 AND is_hypothetical = 0
         ORDER BY is_primary_key DESC, name`
    );
    const columns = await msIndexColumns(session, type, obj);
    return indexes.map(
        ([id, name, unique, primary, constraint, typeDesc, filter]) => ({
            name,
            unique: !!unique,
            primary: !!primary,
            constraint: !!constraint,
            clustered: /^CLUSTERED/.test(String(typeDesc)),
            columnstore: /COLUMNSTORE/.test(String(typeDesc)),
            filter: text(filter),
            ...(columns.get(id) ?? { keys: [], include: [] }),
        })
    );
}

const msComment = (type, comment, ...levels) =>
    `EXEC sys.sp_addextendedproperty N'MS_Description', ${literal(type, comment)}, ${levels
        .map((v) => literal(type, v))
        .join(', ')};`;

async function msTableDdl(session, type, item) {
    const obj = msObject(type, item.schema, item.name);
    const target = qualified(type, item.schema, item.name);
    const columns = await rowsOf(
        session,
        `SELECT c.name, t.name, c.max_length, c.precision, c.scale, c.is_nullable,
                c.is_identity, CAST(idc.seed_value AS nvarchar(40)), CAST(idc.increment_value AS nvarchar(40)),
                cc.definition, cc.is_persisted, dc.name, dc.definition,
                CAST(ep.value AS nvarchar(4000))
         FROM sys.columns c
         JOIN sys.types t ON t.user_type_id = c.user_type_id
         LEFT JOIN sys.identity_columns idc ON idc.object_id = c.object_id AND idc.column_id = c.column_id
         LEFT JOIN sys.computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
         LEFT JOIN sys.default_constraints dc ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
         LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = c.object_id
              AND ep.minor_id = c.column_id AND ep.name = 'MS_Description'
         WHERE c.object_id = ${obj}
         ORDER BY c.column_id`
    );
    if (columns.length === 0) throw new Error('找不到这张表');
    const lines = columns.map(
        ([
            col,
            typeName,
            maxLength,
            precision,
            scale,
            nullable,
            identity,
            seed,
            increment,
            computed,
            persisted,
            defaultName,
            defaultDef,
        ]) => {
            if (computed) {
                return `    ${ident(type, col)} AS ${computed}${persisted ? ' PERSISTED' : ''}`;
            }
            let line = `    ${ident(type, col)} ${msTypeText(typeName, maxLength, precision, scale)}`;
            if (identity) line += ` IDENTITY(${seed ?? 1}, ${increment ?? 1})`;
            line += nullable ? ' NULL' : ' NOT NULL';
            if (defaultDef) {
                line += ` CONSTRAINT ${ident(type, defaultName)} DEFAULT ${defaultDef}`;
            }
            return line;
        }
    );
    const indexes = await msIndexes(session, type, obj);
    for (const idx of indexes.filter((i) => i.primary || i.constraint)) {
        lines.push(
            `    CONSTRAINT ${ident(type, idx.name)} ${idx.primary ? 'PRIMARY KEY' : 'UNIQUE'} ${idx.clustered ? 'CLUSTERED' : 'NONCLUSTERED'} (${idx.keys.join(', ')})`
        );
    }
    const checks = await rowsOf(
        session,
        `SELECT name, definition FROM sys.check_constraints WHERE parent_object_id = ${obj} ORDER BY name`
    );
    for (const [name, def] of checks) {
        lines.push(`    CONSTRAINT ${ident(type, name)} CHECK ${def}`);
    }
    const parts = [`CREATE TABLE ${target} (\n${lines.join(',\n')}\n);`];
    for (const idx of indexes.filter((i) => !i.primary && !i.constraint)) {
        if (idx.columnstore) {
            parts.push(
                `CREATE ${idx.clustered ? 'CLUSTERED' : 'NONCLUSTERED'} COLUMNSTORE INDEX ${ident(type, idx.name)} ON ${target}${idx.keys.length ? ` (${idx.keys.join(', ')})` : ''};`
            );
            continue;
        }
        const include = idx.include.length
            ? ` INCLUDE (${idx.include.join(', ')})`
            : '';
        const where = idx.filter ? ` WHERE ${idx.filter}` : '';
        parts.push(
            `CREATE ${idx.unique ? 'UNIQUE ' : ''}${idx.clustered ? 'CLUSTERED' : 'NONCLUSTERED'} INDEX ${ident(type, idx.name)} ON ${target} (${idx.keys.join(', ')})${include}${where};`
        );
    }
    const fks = await rowsOf(
        session,
        `SELECT fk.name, OBJECT_SCHEMA_NAME(fk.referenced_object_id), OBJECT_NAME(fk.referenced_object_id),
                fk.delete_referential_action_desc, fk.update_referential_action_desc,
                pc.name, rc.name
         FROM sys.foreign_keys fk
         JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
         JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
         JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
         WHERE fk.parent_object_id = ${obj}
         ORDER BY fk.name, fkc.constraint_column_id`
    );
    const byFk = new Map();
    for (const [
        name,
        refSchema,
        refTable,
        onDelete,
        onUpdate,
        col,
        refCol,
    ] of fks) {
        const fk = byFk.get(name) ?? {
            ref: qualified(type, refSchema, refTable),
            onDelete,
            onUpdate,
            cols: [],
            refCols: [],
        };
        fk.cols.push(ident(type, col));
        fk.refCols.push(ident(type, refCol));
        byFk.set(name, fk);
    }
    for (const [name, fk] of byFk) {
        const actions = [
            fk.onDelete && fk.onDelete !== 'NO_ACTION'
                ? ` ON DELETE ${fk.onDelete.replace(/_/g, ' ')}`
                : '',
            fk.onUpdate && fk.onUpdate !== 'NO_ACTION'
                ? ` ON UPDATE ${fk.onUpdate.replace(/_/g, ' ')}`
                : '',
        ].join('');
        parts.push(
            `ALTER TABLE ${target} ADD CONSTRAINT ${ident(type, name)} FOREIGN KEY (${fk.cols.join(', ')}) REFERENCES ${fk.ref} (${fk.refCols.join(', ')})${actions};`
        );
    }
    const tableComment = await rowsOf(
        session,
        `SELECT CAST(value AS nvarchar(4000)) FROM sys.extended_properties
         WHERE class = 1 AND major_id = ${obj} AND minor_id = 0 AND name = 'MS_Description'`
    );
    const levels = ['SCHEMA', item.schema, 'TABLE', item.name];
    if (tableComment[0]?.[0]) {
        parts.push(msComment(type, tableComment[0][0], ...levels));
    }
    for (const row of columns) {
        if (row[13]) {
            parts.push(msComment(type, row[13], ...levels, 'COLUMN', row[0]));
        }
    }
    return parts.join('\n\n');
}

const ms = {
    // 只列有权限访问、在线的库；系统库只在连接本来就指向它时列出。
    async databases(session) {
        const rows = await rowsOf(
            session,
            `SELECT name FROM sys.databases
             WHERE state = 0 AND HAS_DBACCESS(name) = 1 AND (database_id > 4 OR name = DB_NAME())
             ORDER BY name`
        );
        return rows.map(([name]) => ({ kind: 'database', name }));
    },
    // 角色自带的模式（db_owner 等）编号从 16384 开始，不列。
    async schemas(session) {
        const rows = await rowsOf(
            session,
            `SELECT name FROM sys.schemas
             WHERE schema_id < 16384 AND name NOT IN ('sys', 'INFORMATION_SCHEMA', 'guest')
             ORDER BY name`
        );
        return rows.map(([name]) => ({ kind: 'schema', name }));
    },
    async objects(session, type, { schema }) {
        const rows = await rowsOf(
            session,
            `SELECT o.name, RTRIM(o.type), CAST(ep.value AS nvarchar(4000)),
                    (SELECT SUM(p.rows) FROM sys.partitions p WHERE p.object_id = o.object_id AND p.index_id IN (0, 1))
             FROM sys.objects o
             LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = o.object_id
                  AND ep.minor_id = 0 AND ep.name = 'MS_Description'
             WHERE o.schema_id = SCHEMA_ID(${literal(type, schema)}) AND o.is_ms_shipped = 0
               AND o.type IN ('U', 'V', 'P', 'PC', 'FN', 'IF', 'TF', 'FS', 'FT')
             ORDER BY o.name`
        );
        return rows.map(([name, objectType, comment, count]) => {
            const kind = MS_KIND[objectType] ?? 'function';
            return {
                kind,
                name,
                comment: text(comment),
                rows: kind === 'table' ? num(count) : undefined,
            };
        });
    },
    async tableChildren(session, type, { schema, name }) {
        const obj = msObject(type, schema, name);
        const columns = await rowsOf(
            session,
            `SELECT c.name, t.name, c.max_length, c.precision, c.scale, c.is_nullable,
                    CAST(ep.value AS nvarchar(4000)),
                    CASE WHEN EXISTS (SELECT 1 FROM sys.indexes i
                                      JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
                                      WHERE i.object_id = c.object_id AND i.is_primary_key = 1 AND ic.column_id = c.column_id)
                         THEN 1 ELSE 0 END
             FROM sys.columns c
             JOIN sys.types t ON t.user_type_id = c.user_type_id
             LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = c.object_id
                  AND ep.minor_id = c.column_id AND ep.name = 'MS_Description'
             WHERE c.object_id = ${obj}
             ORDER BY c.column_id`
        );
        const indexes = await msIndexes(session, type, obj).catch(() => []);
        return [
            ...columns.map(
                ([
                    col,
                    typeName,
                    maxLength,
                    precision,
                    scale,
                    nullable,
                    comment,
                    pk,
                ]) => ({
                    kind: 'column',
                    name: col,
                    detail: msTypeText(typeName, maxLength, precision, scale),
                    notNull: !nullable,
                    primaryKey: !!pk,
                    comment: text(comment),
                })
            ),
            ...indexes.map((idx) => ({
                kind: 'index',
                name: idx.name,
                unique: idx.unique,
                primaryKey: idx.primary,
                detail: `(${idx.keys.join(', ').replace(/[[\]]/g, '')})`,
            })),
        ];
    },
    async ddl(session, type, item) {
        if (item.kind === 'table') return msTableDdl(session, type, item);
        const rows = await rowsOf(
            session,
            `SELECT OBJECT_DEFINITION(${msObject(type, item.schema, item.name)})`
        );
        const body = rows[0]?.[0];
        if (body === null || body === undefined) {
            throw new Error(
                '读不到定义：对象不存在，或定义已加密（WITH ENCRYPTION）'
            );
        }
        return String(body).trim();
    },
};

// ---- Oracle：对象树第一层是模式（用户），所有请求用同一个会话 ----

function oraTypeText(
    dataType,
    dataLength,
    charLength,
    charUsed,
    precision,
    scale
) {
    const t = String(dataType ?? '');
    if (/^N?(VAR)?CHAR2?$/.test(t)) {
        if (t.startsWith('N')) return `${t}(${charLength})`;
        return charUsed === 'C'
            ? `${t}(${charLength} CHAR)`
            : `${t}(${dataLength})`;
    }
    if (t === 'NUMBER') {
        if (precision === null || precision === undefined) {
            return scale === null || scale === undefined || scale === ''
                ? 'NUMBER'
                : `NUMBER(*, ${scale})`;
        }
        return Number(scale)
            ? `NUMBER(${precision}, ${scale})`
            : `NUMBER(${precision})`;
    }
    if (t === 'FLOAT' && Number(precision) !== 126)
        return `FLOAT(${precision})`;
    if (t === 'RAW') return `RAW(${dataLength})`;
    return t;
}

const ORA_KIND = {
    TABLE: 'table',
    VIEW: 'view',
    'MATERIALIZED VIEW': 'materializedView',
    PROCEDURE: 'procedure',
    PACKAGE: 'procedure',
    FUNCTION: 'function',
};

// DBMS_METADATA 的对象类型名。
const ORA_DDL_TYPE = {
    TABLE: 'TABLE',
    VIEW: 'VIEW',
    'MATERIALIZED VIEW': 'MATERIALIZED_VIEW',
    PROCEDURE: 'PROCEDURE',
    PACKAGE: 'PACKAGE',
    FUNCTION: 'FUNCTION',
};

// 不输出存储参数（表空间、段属性），每条语句以分号结尾。
const ORA_DDL_SETUP = `BEGIN
  DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM, 'SEGMENT_ATTRIBUTES', FALSE);
  DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM, 'STORAGE', FALSE);
  DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM, 'SQLTERMINATOR', TRUE);
END;`;

const ora = {
    // 自建的用户（不含 Oracle 自带的）和当前用户。
    async databases(session) {
        const rows = await rowsOf(
            session,
            `SELECT username FROM all_users
             WHERE oracle_maintained = 'N' OR username = SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')
             ORDER BY CASE WHEN username = SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') THEN 0 ELSE 1 END, username`
        );
        return rows.map(([name]) => ({ kind: 'database', name }));
    },
    // 物化视图在 all_objects 里同时有一条同名的 TABLE，不重复列出。
    async objects(session, type, { database }) {
        const owner = literal(type, database);
        const rows = await rowsOf(
            session,
            `SELECT o.object_name, o.object_type, c.comments, t.num_rows
             FROM all_objects o
             LEFT JOIN all_tab_comments c ON c.owner = o.owner AND c.table_name = o.object_name
                  AND o.object_type IN ('TABLE', 'VIEW')
             LEFT JOIN all_tables t ON t.owner = o.owner AND t.table_name = o.object_name
                  AND o.object_type = 'TABLE'
             WHERE o.owner = ${owner} AND o.secondary = 'N' AND o.object_name NOT LIKE 'BIN$%'
               AND o.object_type IN ('TABLE', 'VIEW', 'MATERIALIZED VIEW', 'PROCEDURE', 'FUNCTION', 'PACKAGE')
               AND NOT (o.object_type = 'TABLE' AND EXISTS (
                   SELECT 1 FROM all_mviews m WHERE m.owner = o.owner AND m.mview_name = o.object_name))
             ORDER BY o.object_name`
        );
        return rows.map(([name, objectType, comment, count]) => {
            const kind = ORA_KIND[objectType] ?? 'function';
            return {
                kind,
                name,
                comment: text(comment),
                rows: kind === 'table' ? num(count) : undefined,
            };
        });
    },
    async tableChildren(session, type, { database, name }) {
        const owner = literal(type, database);
        const table = literal(type, name);
        const columns = await rowsOf(
            session,
            `SELECT c.column_name, c.data_type, c.data_length, c.char_length, c.char_used,
                    c.data_precision, c.data_scale, c.nullable, cc.comments,
                    CASE WHEN EXISTS (
                        SELECT 1 FROM all_constraints k
                        JOIN all_cons_columns kc ON kc.owner = k.owner AND kc.constraint_name = k.constraint_name
                        WHERE k.owner = c.owner AND k.table_name = c.table_name
                          AND k.constraint_type = 'P' AND kc.column_name = c.column_name)
                    THEN 1 ELSE 0 END
             FROM all_tab_columns c
             LEFT JOIN all_col_comments cc ON cc.owner = c.owner AND cc.table_name = c.table_name
                  AND cc.column_name = c.column_name
             WHERE c.owner = ${owner} AND c.table_name = ${table}
             ORDER BY c.column_id`
        );
        const indexes = await rowsOf(
            session,
            `SELECT i.index_name, i.uniqueness,
                    LISTAGG(ic.column_name, ', ') WITHIN GROUP (ORDER BY ic.column_position),
                    (SELECT MAX(k.constraint_type) FROM all_constraints k
                     WHERE k.owner = i.table_owner AND k.index_name = i.index_name AND k.constraint_type = 'P')
             FROM all_indexes i
             JOIN all_ind_columns ic ON ic.index_owner = i.owner AND ic.index_name = i.index_name
             WHERE i.table_owner = ${owner} AND i.table_name = ${table}
             GROUP BY i.index_name, i.uniqueness, i.table_owner
             ORDER BY i.index_name`
        ).catch(() => []);
        return [
            ...columns.map(
                ([
                    col,
                    dataType,
                    dataLength,
                    charLength,
                    charUsed,
                    precision,
                    scale,
                    nullable,
                    comment,
                    pk,
                ]) => ({
                    kind: 'column',
                    name: col,
                    detail: oraTypeText(
                        dataType,
                        dataLength,
                        charLength,
                        charUsed,
                        precision,
                        scale
                    ),
                    notNull: nullable === 'N',
                    primaryKey: Number(pk) === 1,
                    comment: text(comment),
                })
            ),
            ...indexes.map(([indexName, uniqueness, cols, primary]) => ({
                kind: 'index',
                name: indexName,
                unique: uniqueness === 'UNIQUE',
                primaryKey: primary === 'P',
                detail: `(${cols})`,
            })),
        ];
    },
    // 用 DBMS_METADATA 生成；表还附上不属于约束的索引和注释。
    async ddl(session, type, item) {
        const owner = literal(type, item.database);
        const name = literal(type, item.name);
        const found = await rowsOf(
            session,
            `SELECT object_type FROM all_objects
             WHERE owner = ${owner} AND object_name = ${name}
               AND object_type IN ('TABLE', 'VIEW', 'MATERIALIZED VIEW', 'PROCEDURE', 'FUNCTION', 'PACKAGE')
             ORDER BY CASE object_type WHEN 'MATERIALIZED VIEW' THEN 0 ELSE 1 END`
        );
        const objectType = found[0]?.[0];
        if (!objectType) throw new Error('找不到这个对象，或没有权限查看');
        await session.command(ORA_DDL_SETUP);
        const ddlOf = async (sql) =>
            String((await rowsOf(session, sql))[0]?.[0] ?? '').trim();
        const parts = [
            await ddlOf(
                `SELECT DBMS_METADATA.GET_DDL('${ORA_DDL_TYPE[objectType]}', ${name}, ${owner}) FROM dual`
            ),
        ];
        if (objectType === 'TABLE') {
            const indexes = await rowsOf(
                session,
                `SELECT i.index_name FROM all_indexes i
                 WHERE i.table_owner = ${owner} AND i.table_name = ${name}
                   AND i.index_type NOT IN ('LOB', 'IOT - TOP')
                   AND NOT EXISTS (SELECT 1 FROM all_constraints k
                                   WHERE k.owner = i.table_owner AND k.index_name = i.index_name)
                 ORDER BY i.index_name`
            );
            for (const [indexName] of indexes) {
                parts.push(
                    await ddlOf(
                        `SELECT DBMS_METADATA.GET_DDL('INDEX', ${literal(type, indexName)}, ${owner}) FROM dual`
                    ).catch(() => '')
                );
            }
            // 没有注释时 Oracle 报 ORA-31608，忽略。
            parts.push(
                await ddlOf(
                    `SELECT DBMS_METADATA.GET_DEPENDENT_DDL('COMMENT', ${name}, ${owner}) FROM dual`
                ).catch(() => '')
            );
        }
        return parts.filter(Boolean).join('\n\n');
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
              : isMs(type)
                ? ms
                : type === 'oracle'
                  ? ora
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

// PostgreSQL 一个连接只能看一个库，浏览别的库时换库名另开会话；SQL Server 也按库分开会话。
function sessionTarget({ owner, databaseType, connection, database }) {
    const targetDb =
        hasSchemas(databaseType) && database ? database : connection?.database;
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
                return hasSchemas(type)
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

module.exports = {
    listChildren,
    objectDdl,
    literal,
    ident,
    qualified,
    oraTypeText,
};
