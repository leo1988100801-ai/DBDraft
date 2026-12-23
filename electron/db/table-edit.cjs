// 表数据编辑：读表的键和列，把界面上的修改转成 UPDATE、DELETE、INSERT，用写入执行器在一个事务里执行，
// 每条语句必须正好影响 1 行，否则整体回滚（别人已修改或删除了这一行）。
const { randomUUID } = require('node:crypto');
const { runInTab, closeTab } = require('./sessions.cjs');
const { executeWrite } = require('./write-exec.cjs');
const { planWrite } = require('./write-plan.cjs');
const { explainAuthError } = require('./connection.cjs');

const PG = new Set(['postgresql', 'cockroachdb']);
const MYSQL = new Set(['mysql', 'mariadb']);
const MAX_CHANGES = 2000;

const NUMERIC = {
    pg: /^(smallint|integer|bigint|numeric|decimal|real|double precision|int[248]?|float[48]?|oid)\b/i,
    mysql: /^(tinyint|smallint|mediumint|int|integer|bigint|decimal|numeric|float|double|real)\b/i,
    // SQLite 按声明类型里的关键字决定类型亲和性。
    sqlite: /INT|REAL|FLOA|DOUB|NUM|DEC/i,
    mssql: /^(tinyint|smallint|int|bigint|decimal|numeric|float|real|money|smallmoney|bit)\b/i,
    ora: /^(NUMBER|FLOAT|BINARY_FLOAT|BINARY_DOUBLE|INTEGER)\b/i,
};
// 这些类型的原值不能可靠地写回比较，只按键定位。
const NO_COMPARE = {
    pg: /(json|xml|\[\]|bytea|money|point|line|lseg|box|path|polygon|circle|tsvector|tsquery)/i,
    mysql: /^(json|float|double|real|tinyblob|blob|mediumblob|longblob|binary|varbinary|bit|geometry|point|linestring|polygon|multi|geometrycollection)\b/i,
    sqlite: /BLOB|REAL|FLOA|DOUB/i,
    // 时间读出来是换算后的文字，decimal、money 读出来是 JS 数字，都可能和库里的值差一点。
    mssql: /^(float|real|decimal|numeric|money|smallmoney|datetime|datetime2|smalldatetime|datetimeoffset|time|text|ntext|image|xml|binary|varbinary|timestamp|rowversion|sql_variant|geography|geometry|hierarchyid)\b/i,
    // NUMBER 按文字读出，不丢精度，可以比较；时间、浮点、大对象不比较。
    ora: /^(FLOAT|BINARY_FLOAT|BINARY_DOUBLE|DATE|TIMESTAMP|INTERVAL|CLOB|NCLOB|BLOB|BFILE|LONG|RAW|ROWID|UROWID|XMLTYPE|JSON|SDO_GEOMETRY)\b/i,
};
// 界面上不能编辑的列类型。
const NO_EDIT = {
    pg: /(\[\]|bytea)/i,
    mysql: /^(tinyblob|blob|mediumblob|longblob|binary|varbinary|bit|geometry|point|linestring|polygon|multi|geometrycollection)\b/i,
    sqlite: /BLOB/i,
    mssql: /^(image|binary|varbinary|timestamp|rowversion|geography|geometry|hierarchyid|sql_variant)\b/i,
    ora: /^(BLOB|BFILE|RAW|LONG|ROWID|UROWID|XMLTYPE|SDO_GEOMETRY)\b/i,
};

const dialectOf = (databaseType) =>
    PG.has(databaseType)
        ? 'pg'
        : MYSQL.has(databaseType)
          ? 'mysql'
          : databaseType === 'sqlite'
            ? 'sqlite'
            : databaseType === 'sql_server'
              ? 'mssql'
              : databaseType === 'oracle'
                ? 'ora'
                : '';

const quoteIdent = (dialect, name) =>
    dialect === 'mysql'
        ? `\`${String(name).replace(/`/g, '``')}\``
        : dialect === 'mssql'
          ? `[${String(name).replace(/]/g, ']]')}]`
          : `"${String(name).replace(/"/g, '""')}"`;

const textLiteral = (dialect, text, { noBackslashEscapes } = {}) => {
    const s = String(text).replace(/'/g, "''");
    if (dialect === 'pg') {
        return s.includes('\\') ? `E'${s.replace(/\\/g, '\\\\')}'` : `'${s}'`;
    }
    if (dialect === 'sqlite' || dialect === 'ora') return `'${s}'`;
    if (dialect === 'mssql') return `N'${s}'`;
    return noBackslashEscapes ? `'${s}'` : `'${s.replace(/\\/g, '\\\\')}'`;
};

const NUMBER_TEXT = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;

/** 值写成 SQL 字面量：null 为 NULL；数字列的数字原样写；布尔按数据库写；对象按 JSON 文本。 */
function literal(dialect, column, value, options) {
    if (value === null || value === undefined) return 'NULL';
    if (typeof value === 'boolean') {
        return dialect === 'pg'
            ? value
                ? 'TRUE'
                : 'FALSE'
            : value
              ? '1'
              : '0';
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) return textLiteral(dialect, String(value));
        return String(value);
    }
    if (typeof value === 'object') {
        return textLiteral(dialect, JSON.stringify(value), options);
    }
    const text = String(value);
    if (NUMERIC[dialect].test(column.type) && NUMBER_TEXT.test(text.trim())) {
        return text.trim();
    }
    return textLiteral(dialect, text, options);
}

// ---- 读表的信息 ----

async function rows(session, sql) {
    return (await session.query(sql))[0]?.rows ?? [];
}

async function pgInfo(session, table) {
    const schema = table.schema
        ? textLiteral('pg', table.schema)
        : 'current_schema()';
    const [rel] = await rows(
        session,
        `SELECT c.oid, c.relkind, n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = ${schema} AND c.relname = ${textLiteral('pg', table.name)}`
    );
    if (!rel) return { reason: '找不到这张表，可能已被删除或改名' };
    const [oid, relkind, nspname] = rel;
    if (relkind !== 'r' && relkind !== 'p') {
        return {
            reason:
                relkind === 'v' || relkind === 'm'
                    ? '视图不能编辑'
                    : '只有普通表可以编辑',
        };
    }
    let columnRows;
    try {
        columnRows = await rows(
            session,
            `SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull,
  a.attgenerated <> '' AS generated, a.attidentity = 'a' AS identity_always
FROM pg_attribute a WHERE a.attrelid = ${Number(oid)} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`
        );
    } catch {
        columnRows = (
            await rows(
                session,
                `SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull
FROM pg_attribute a WHERE a.attrelid = ${Number(oid)} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`
            )
        ).map((r) => [...r, false, false]);
    }
    const columns = columnRows.map(
        ([name, type, notNull, generated, idAlways]) => ({
            name,
            type: String(type ?? ''),
            notNull: notNull === true,
            ...(generated === true
                ? { readOnly: '生成列，由数据库计算' }
                : idAlways === true
                  ? { readOnly: '标识列（GENERATED ALWAYS），由数据库生成' }
                  : {}),
        })
    );
    const indexes = await rows(
        session,
        `SELECT x.indisprimary,
  ARRAY(SELECT a.attname::text FROM unnest(x.indkey::int2[]) WITH ORDINALITY k(n, i)
        JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = k.n
        WHERE k.i <= x.indnkeyatts ORDER BY k.i)
FROM pg_index x WHERE x.indrelid = ${Number(oid)} AND x.indisunique AND x.indpred IS NULL AND x.indexprs IS NULL
ORDER BY x.indisprimary DESC, x.indnkeyatts`
    );
    return {
        schema: nspname,
        columns,
        candidates: indexes.map(([primary, cols]) => ({
            primary: primary === true,
            columns: Array.isArray(cols) ? cols.map(String) : [],
        })),
    };
}

const MYSQL_GENERATED = /\b(VIRTUAL|STORED|PERSISTENT)\b/i;

async function mysqlInfo(session, table, connection) {
    const database = table.database || connection?.database;
    const db = database ? textLiteral('mysql', database) : 'DATABASE()';
    const name = textLiteral('mysql', table.name);
    const [mode] = await rows(session, 'SELECT @@SESSION.sql_mode');
    const noBackslashEscapes = /NO_BACKSLASH_ESCAPES/i.test(String(mode?.[0]));
    const [rel] = await rows(
        session,
        `SELECT TABLE_TYPE, TABLE_SCHEMA FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${db} AND TABLE_NAME = ${name}`
    );
    if (!rel) return { reason: '找不到这张表，可能已被删除或改名' };
    if (!/BASE TABLE/i.test(String(rel[0]))) {
        return {
            reason: /VIEW/i.test(String(rel[0]))
                ? '视图不能编辑'
                : '只有普通表可以编辑',
        };
    }
    const columns = (
        await rows(
            session,
            `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, EXTRA FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = ${db} AND TABLE_NAME = ${name} ORDER BY ORDINAL_POSITION`
        )
    ).map(([col, type, nullable, extra]) => ({
        name: String(col),
        type: String(type ?? ''),
        notNull: String(nullable).toUpperCase() === 'NO',
        ...(MYSQL_GENERATED.test(String(extra ?? '')) &&
        !/DEFAULT_GENERATED/i.test(String(extra))
            ? { readOnly: '生成列，由数据库计算' }
            : {}),
    }));
    const stats = await rows(
        session,
        `SELECT INDEX_NAME, COLUMN_NAME FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = ${db} AND TABLE_NAME = ${name} AND NON_UNIQUE = 0
ORDER BY INDEX_NAME = 'PRIMARY' DESC, INDEX_NAME, SEQ_IN_INDEX`
    );
    const byIndex = new Map();
    for (const [index, col] of stats) {
        const list = byIndex.get(index) ?? [];
        list.push(col === null || col === undefined ? null : String(col));
        byIndex.set(index, list);
    }
    return {
        database: String(rel[1]),
        noBackslashEscapes,
        columns,
        candidates: [...byIndex.entries()]
            .filter(([, cols]) => cols.every((c) => c !== null))
            .map(([index, cols]) => ({
                primary: index === 'PRIMARY',
                columns: cols,
            })),
    };
}

async function sqliteInfo(session, table) {
    const name = textLiteral('sqlite', table.name);
    const [rel] = await rows(
        session,
        `SELECT type FROM sqlite_schema WHERE name = ${name} AND type IN ('table', 'view')`
    );
    if (!rel) return { reason: '找不到这张表，可能已被删除或改名' };
    if (rel[0] !== 'table') return { reason: '视图不能编辑' };
    // hidden：2、3 是生成列，1 是虚拟表的隐藏列。
    const columnRows = await rows(
        session,
        `SELECT name, type, "notnull", pk, hidden FROM pragma_table_xinfo(${name}) WHERE hidden <> 1 ORDER BY cid`
    );
    const columns = columnRows.map(([col, type, notNull, pk, hidden]) => ({
        name: String(col),
        type: String(type ?? ''),
        // 主键列按不为空处理：SQLite 旧行为允许非 INTEGER 主键为 NULL，这种行定位时会提示没有值。
        notNull: Number(notNull) === 1 || Number(pk) > 0,
        ...(Number(hidden) >= 2 ? { readOnly: '生成列，由数据库计算' } : {}),
    }));
    const pk = columnRows
        .filter(([, , , order]) => Number(order) > 0)
        .sort((a, b) => Number(a[3]) - Number(b[3]))
        .map(([col]) => String(col));
    const uniques = await rows(
        session,
        `SELECT il.name, (SELECT json_group_array(ii.name) FROM pragma_index_info(il.name) ii)
FROM pragma_index_list(${name}) il WHERE il."unique" = 1 AND il.partial = 0 AND il.origin <> 'pk'`
    );
    return {
        columns,
        candidates: [
            ...(pk.length ? [{ primary: true, columns: pk }] : []),
            ...uniques
                .map(([, cols]) => JSON.parse(String(cols ?? '[]')))
                .filter((cols) => cols.every((c) => c !== null))
                .map((cols) => ({ primary: false, columns: cols })),
        ],
    };
}

async function mssqlInfo(session, table) {
    const schemaExpr = table.schema
        ? textLiteral('mssql', table.schema)
        : 'SCHEMA_NAME()';
    const obj = `OBJECT_ID(QUOTENAME(${schemaExpr}) + N'.' + QUOTENAME(${textLiteral('mssql', table.name)}))`;
    const [rel] = await rows(
        session,
        `SELECT RTRIM(type), SCHEMA_NAME(schema_id), object_id FROM sys.objects WHERE object_id = ${obj}`
    );
    if (!rel) return { reason: '找不到这张表，可能已被删除或改名' };
    const [objectType, schema, objectId] = rel;
    if (objectType === 'V') return { reason: '视图不能编辑' };
    if (objectType !== 'U') return { reason: '只有普通表可以编辑' };
    const id = Number(objectId);
    const columnRows = await rows(
        session,
        `SELECT c.name, TYPE_NAME(c.system_type_id), c.is_nullable, c.is_identity, c.is_computed
FROM sys.columns c WHERE c.object_id = ${id} ORDER BY c.column_id`
    );
    const columns = columnRows.map(
        ([name, type, nullable, identity, computed]) => ({
            name: String(name),
            type: String(type ?? ''),
            notNull: !nullable,
            ...(computed
                ? { readOnly: '计算列，由数据库计算' }
                : identity
                  ? { readOnly: '标识列（IDENTITY），由数据库生成' }
                  : {}),
        })
    );
    const keyRows = await rows(
        session,
        `SELECT i.index_id, i.is_primary_key, c.name
FROM sys.indexes i
JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
WHERE i.object_id = ${id} AND i.is_unique = 1 AND i.has_filter = 0 AND ic.is_included_column = 0
ORDER BY i.index_id, ic.key_ordinal`
    );
    const byIndex = new Map();
    for (const [indexId, primary, col] of keyRows) {
        const entry = byIndex.get(indexId) ?? {
            primary: !!primary,
            columns: [],
        };
        entry.columns.push(String(col));
        byIndex.set(indexId, entry);
    }
    return { schema, columns, candidates: [...byIndex.values()] };
}

async function oraInfo(session, table) {
    const owner = table.database || table.schema;
    const ownerExpr = owner
        ? textLiteral('ora', owner)
        : "SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')";
    const name = textLiteral('ora', table.name);
    const [rel] = await rows(
        session,
        `SELECT object_type, owner FROM all_objects
WHERE owner = ${ownerExpr} AND object_name = ${name} AND object_type IN ('TABLE', 'VIEW', 'MATERIALIZED VIEW')
ORDER BY CASE object_type WHEN 'TABLE' THEN 1 ELSE 0 END`
    );
    if (!rel) return { reason: '找不到这张表，可能已被删除或改名' };
    const [objectType, schema] = rel;
    if (objectType !== 'TABLE') {
        return {
            reason: objectType === 'VIEW' ? '视图不能编辑' : '物化视图不能编辑',
        };
    }
    const schemaLit = textLiteral('ora', schema);
    const columnRows = await rows(
        session,
        `SELECT c.column_name, c.data_type, c.nullable, c.virtual_column, ic.generation_type
FROM all_tab_cols c
LEFT JOIN all_tab_identity_cols ic ON ic.owner = c.owner AND ic.table_name = c.table_name AND ic.column_name = c.column_name
WHERE c.owner = ${schemaLit} AND c.table_name = ${name} AND c.hidden_column = 'NO'
ORDER BY c.column_id`
    );
    const columns = columnRows.map(
        ([col, type, nullable, virtual, generation]) => ({
            name: String(col),
            type: String(type ?? ''),
            notNull: nullable === 'N',
            ...(virtual === 'YES'
                ? { readOnly: '虚拟列，由数据库计算' }
                : generation === 'ALWAYS'
                  ? { readOnly: '标识列（GENERATED ALWAYS），由数据库生成' }
                  : {}),
        })
    );
    // 唯一索引（含主键、唯一约束用的索引）；函数索引不能用来定位。
    const keyRows = await rows(
        session,
        `SELECT i.index_name,
       CASE WHEN EXISTS (SELECT 1 FROM all_constraints k WHERE k.owner = i.table_owner
            AND k.index_name = i.index_name AND k.constraint_type = 'P') THEN 1 ELSE 0 END,
       ic.column_name
FROM all_indexes i
JOIN all_ind_columns ic ON ic.index_owner = i.owner AND ic.index_name = i.index_name
WHERE i.table_owner = ${schemaLit} AND i.table_name = ${name} AND i.uniqueness = 'UNIQUE'
  AND i.index_type IN ('NORMAL', 'IOT - TOP')
ORDER BY i.index_name, ic.column_position`
    );
    const byIndex = new Map();
    for (const [indexName, primary, col] of keyRows) {
        const entry = byIndex.get(indexName) ?? {
            primary: Number(primary) === 1,
            columns: [],
        };
        entry.columns.push(String(col));
        byIndex.set(indexName, entry);
    }
    return { schema, columns, candidates: [...byIndex.values()] };
}

/** 选定位用的键：主键优先，否则选列都不为空的唯一索引（列少的优先）。 */
function pickKey(columns, candidates) {
    const notNull = new Set(
        columns.filter((c) => c.notNull).map((c) => c.name)
    );
    const usable = candidates.filter(
        (c) => c.columns.length && c.columns.every((name) => notNull.has(name))
    );
    usable.sort(
        (a, b) =>
            Number(b.primary) - Number(a.primary) ||
            a.columns.length - b.columns.length
    );
    return usable[0]?.columns;
}

/** 能否编辑、为什么不能；能编辑时给出键和列。用只读的临时会话。 */
async function tableEditInfo({ owner, databaseType, connection, table }) {
    const dialect = dialectOf(databaseType);
    if (!dialect) {
        return {
            editable: false,
            reason:
                databaseType === 'clickhouse'
                    ? 'ClickHouse 不支持按行修改和事务，表数据只能浏览'
                    : '这种数据库暂不支持编辑表数据',
        };
    }
    if (connection?.readOnly) {
        return { editable: false, reason: '只读连接，不能编辑' };
    }
    if (!table?.name) return { editable: false, reason: '没有指定表' };
    const tabId = `edit-info-${randomUUID()}`;
    try {
        const info = await runInTab(
            {
                owner,
                tabId,
                databaseType,
                connection: { ...connection, readOnly: true },
            },
            (session) => readTableInfo(session, databaseType, table, connection)
        );
        if (info.reason) return { editable: false, reason: info.reason };
        const key = pickKey(info.columns, info.candidates);
        if (!key) {
            return {
                editable: false,
                reason: '没有主键或唯一键，不能编辑',
                columns: info.columns,
            };
        }
        return {
            editable: true,
            key,
            columns: info.columns.map((c) =>
                !c.readOnly && NO_EDIT[dialect].test(c.type)
                    ? { ...c, readOnly: '这种类型不支持在表格里编辑' }
                    : c
            ),
            ...(info.schema ? { schema: info.schema } : {}),
            ...(info.database ? { database: info.database } : {}),
            ...(info.noBackslashEscapes ? { noBackslashEscapes: true } : {}),
        };
    } catch (error) {
        throw explainAuthError(error);
    } finally {
        await closeTab(owner, tabId).catch(() => {});
    }
}

/** 按数据库读表的列和唯一键；不能写入时返回 reason。 */
function readTableInfo(session, databaseType, table, connection) {
    const dialect = dialectOf(databaseType);
    return dialect === 'pg'
        ? pgInfo(session, table)
        : dialect === 'sqlite'
          ? sqliteInfo(session, table)
          : dialect === 'mssql'
            ? mssqlInfo(session, table)
            : dialect === 'ora'
              ? oraInfo(session, table)
              : mysqlInfo(session, table, connection);
}

/** 语句里用的完整表名。 */
function targetName(dialect, table, info) {
    const q = (name) => quoteIdent(dialect, name);
    return dialect === 'pg'
        ? `${q(info.schema ?? table.schema ?? 'public')}.${q(table.name)}`
        : dialect === 'mssql'
          ? `${q(info.schema ?? table.schema ?? 'dbo')}.${q(table.name)}`
          : dialect === 'ora'
            ? `${q(info.schema ?? table.database ?? table.schema)}.${q(table.name)}`
            : info.database
              ? `${q(info.database)}.${q(table.name)}`
              : q(table.name);
}

// ---- 生成语句 ----

const entriesOf = (record) =>
    record && typeof record === 'object' && !Array.isArray(record)
        ? Object.entries(record)
        : [];

/**
 * 把修改转成语句：先 DELETE，再 UPDATE，最后 INSERT。
 * UPDATE 按键定位，并带上改动列的原值（原值不能可靠比较的类型除外），别人改过这一行时影响 0 行。
 * changes: { updates: [{ key, old, set }], deletes: [{ key }], inserts: [{ values }] }
 */
function buildEditStatements({ databaseType, table, info, changes }) {
    const dialect = dialectOf(databaseType);
    if (!dialect || !info?.editable) {
        throw new Error(info?.reason ?? '这张表不能编辑');
    }
    const byName = new Map(info.columns.map((c) => [c.name, c]));
    const column = (name, { write } = {}) => {
        const c = byName.get(name);
        if (!c) throw new Error(`表里没有列 ${name}，请刷新后重试`);
        if (write && (c.readOnly || NO_EDIT[dialect].test(c.type))) {
            throw new Error(
                `列 ${name} 不能修改：${c.readOnly ?? '这种类型不支持编辑'}`
            );
        }
        return c;
    };
    const options = { noBackslashEscapes: info.noBackslashEscapes };
    const q = (name) => quoteIdent(dialect, name);
    const lit = (c, value) => literal(dialect, c, value, options);
    const target = targetName(dialect, table, info);
    const keyWhere = (key) =>
        info.key.map((name) => {
            const c = column(name);
            const value = key?.[name];
            if (value === null || value === undefined) {
                throw new Error(`键列 ${name} 没有值，不能定位这一行`);
            }
            if (typeof value === 'object') {
                throw new Error(`键列 ${name} 的值不能用来定位`);
            }
            return `${q(name)} = ${lit(c, value)}`;
        });
    const comparable = (c, value) =>
        !NO_COMPARE[dialect].test(c.type) &&
        (value === null || typeof value !== 'object');

    const updates = Array.isArray(changes?.updates) ? changes.updates : [];
    const deletes = Array.isArray(changes?.deletes) ? changes.deletes : [];
    const inserts = Array.isArray(changes?.inserts) ? changes.inserts : [];
    if (updates.length + deletes.length + inserts.length > MAX_CHANGES) {
        throw new Error(`一次最多提交 ${MAX_CHANGES} 行修改，请分几次提交`);
    }
    const statements = [];
    for (const d of deletes) {
        statements.push(
            `DELETE FROM ${target} WHERE ${keyWhere(d?.key).join(' AND ')}`
        );
    }
    for (const u of updates) {
        const set = entriesOf(u?.set);
        if (!set.length) continue;
        const where = keyWhere(u?.key);
        const sets = set.map(([name, value]) => {
            const c = column(name, { write: true });
            const hasOld =
                !!u?.old && Object.prototype.hasOwnProperty.call(u.old, name);
            const old = hasOld ? u.old[name] : undefined;
            if (hasOld && !info.key.includes(name) && comparable(c, old)) {
                where.push(
                    old === null || old === undefined
                        ? `${q(name)} IS NULL`
                        : `${q(name)} = ${lit(c, old)}`
                );
            }
            return `${q(name)} = ${lit(c, value)}`;
        });
        statements.push(
            `UPDATE ${target} SET ${sets.join(', ')} WHERE ${where.join(' AND ')}`
        );
    }
    for (const i of inserts) {
        const values = entriesOf(i?.values).map(([name, value]) => [
            column(name, { write: true }),
            value,
        ]);
        statements.push(
            values.length
                ? `INSERT INTO ${target} (${values.map(([c]) => q(c.name)).join(', ')}) VALUES (${values.map(([c, v]) => lit(c, v)).join(', ')})`
                : dialect === 'mysql'
                  ? `INSERT INTO ${target} () VALUES ()`
                  : dialect === 'ora'
                    ? `INSERT INTO ${target} (${q(info.columns[0].name)}) VALUES (DEFAULT)`
                    : `INSERT INTO ${target} DEFAULT VALUES`
        );
    }
    if (!statements.length) throw new Error('没有要提交的修改');
    return statements;
}

/** 生成语句和执行方案，供提交前预览。 */
async function previewTableEdit({
    owner,
    databaseType,
    connection,
    table,
    changes,
}) {
    const info = await tableEditInfo({
        owner,
        databaseType,
        connection,
        table,
    });
    const statements = buildEditStatements({
        databaseType,
        table,
        info,
        changes,
    });
    return { statements, plan: planWrite({ databaseType, statements }) };
}

/** 重新读表的键、生成语句后执行；每条语句应影响 1 行。 */
async function executeTableEdit({
    owner,
    tabId,
    databaseType,
    connection,
    guard,
    confirm,
    table,
    changes,
    log,
}) {
    const info = await tableEditInfo({
        owner,
        databaseType,
        connection,
        table,
    });
    const statements = buildEditStatements({
        databaseType,
        table,
        info,
        changes,
    });
    return executeWrite({
        owner,
        tabId,
        databaseType,
        connection,
        guard,
        confirm,
        statements,
        forbidDrop: true,
        expectRows: statements.map(() => 1),
        log: log && { ...log, action: 'edit' },
    });
}

module.exports = {
    tableEditInfo,
    buildEditStatements,
    previewTableEdit,
    executeTableEdit,
    pickKey,
    literal,
    readTableInfo,
    targetName,
    dialectOf,
    quoteIdent,
    textLiteral,
    NO_EDIT,
};
