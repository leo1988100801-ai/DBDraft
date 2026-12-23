// 写入的执行方案：把一次提交的语句按数据库的事务能力分组，标出危险语句，
// 并给出估算影响行数用的查询。只看词法，不连接数据库。
const {
    splitStatements,
    firstKeyword,
    skipComment,
    skipQuoted,
} = require('./sql-split.cjs');
const { isReadOnlyStatement, stripLiterals } = require('./readonly.cjs');

const DDL = new Set([
    'CREATE',
    'ALTER',
    'DROP',
    'TRUNCATE',
    'RENAME',
    'COMMENT',
    'GRANT',
    'REVOKE',
    'REINDEX',
    'CLUSTER',
    'REFRESH',
    'OPTIMIZE',
    'ATTACH',
    'DETACH',
    'EXCHANGE',
]);
// Oracle 里这些也是 DDL，执行时会先提交当前事务。
const ORACLE_DDL = new Set([
    'PURGE',
    'FLASHBACK',
    'AUDIT',
    'NOAUDIT',
    'ANALYZE',
    'ASSOCIATE',
    'DISASSOCIATE',
]);
const isDdl = (type, keyword) =>
    DDL.has(keyword) || (type === 'oracle' && ORACLE_DDL.has(keyword));
const TX_CONTROL = new Set([
    'BEGIN',
    'START',
    'COMMIT',
    'END',
    'ROLLBACK',
    'ABORT',
    'SAVEPOINT',
    'RELEASE',
]);
// PostgreSQL 里不能放进事务块的语句。
const PG_NO_TX =
    /^\s*(vacuum|create\s+database|drop\s+database|create\s+tablespace|drop\s+tablespace|alter\s+system)\b|\bconcurrently\b/i;
// SQL Server 里不能放进用户事务的语句。
const MSSQL_NO_TX =
    /^\s*((create|alter|drop)\s+database|backup|restore|reconfigure|kill|shutdown|(create|alter|drop)\s+fulltext|alter\s+server|(create|alter|drop)\s+(availability\s+group|endpoint))\b/i;
const DESTRUCTIVE_DROP =
    /\bdrop\s+(?!default\b|not\s+null\b|identity\b|expression\b)/i;

const isPg = (type) => type === 'postgresql' || type === 'cockroachdb';
const isMy = (type) => type === 'mysql' || type === 'mariadb';
// 执行 DDL 前会先提交当前事务的数据库。
const implicitDdl = (type) => isMy(type) || type === 'oracle';

/** 扫描最外层（不在括号、字符串、注释里）的单词、左括号和逗号的位置。 */
function scanTop(sql, type) {
    const words = [];
    const opens = [];
    const commas = [];
    let depth = 0;
    let i = 0;
    while (i < sql.length) {
        const comment = skipComment(sql, i, type);
        if (comment !== -1) {
            i = comment;
            continue;
        }
        const quoted = skipQuoted(sql, i, type);
        if (quoted !== -1) {
            i = quoted;
            continue;
        }
        const c = sql[i];
        if (c === '(') {
            if (depth === 0) opens.push(i);
            depth += 1;
        } else if (c === ')') {
            depth = Math.max(0, depth - 1);
        } else if (c === ',' && depth === 0) {
            commas.push(i);
        } else if (
            /[A-Za-z_]/.test(c) &&
            !/[A-Za-z0-9_$]/.test(sql[i - 1] ?? '')
        ) {
            const m = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(sql.slice(i));
            if (depth === 0) {
                words.push({
                    word: m[0].toUpperCase(),
                    start: i,
                    end: i + m[0].length,
                });
            }
            i += m[0].length;
            continue;
        }
        i += 1;
    }
    return { words, opens, commas };
}

// ClickHouse 的 ALTER TABLE t DELETE / UPDATE 是修改数据，不是结构变更。
const isChMutation = (type, keyword, words) =>
    type === 'clickhouse' &&
    keyword === 'ALTER' &&
    words.some((t, i) => i > 1 && (t.word === 'DELETE' || t.word === 'UPDATE'));

// SQL Server 的 BEGIN 后面不是 TRAN 时是语句块（BEGIN ... END、BEGIN TRY），按普通语句处理。
const MSSQL_TX_WORD = /^\s*\w+\s+(TRAN|TRANSACTION|DISTRIBUTED)\b/i;
const MSSQL_SAVE = /^\s*SAVE\s+(TRAN|TRANSACTION)\b/i;
// Oracle 没有 BEGIN 事务：BEGIN、DECLARE 开头的是 PL/SQL 块；SET TRANSACTION 开始事务。
const ORACLE_SET_TX = /^\s*SET\s+TRANSACTION\b/i;
const ORACLE_TX_CONTROL = new Set(['COMMIT', 'ROLLBACK', 'SAVEPOINT']);
function isTxControl(statement, type, keyword) {
    if (type === 'oracle') {
        return (
            ORACLE_TX_CONTROL.has(keyword) ||
            ORACLE_SET_TX.test(stripLiterals(statement, type))
        );
    }
    if (type !== 'sql_server') return TX_CONTROL.has(keyword);
    const body = stripLiterals(statement, type);
    if (MSSQL_SAVE.test(body)) return true;
    if (keyword === 'BEGIN') return MSSQL_TX_WORD.test(body);
    return TX_CONTROL.has(keyword);
}

function classify(statement, type, words = scanTop(statement, type).words) {
    const keyword = firstKeyword(statement, type);
    if (isTxControl(statement, type, keyword)) {
        const error = new Error(
            '语句里不要写 BEGIN、COMMIT、ROLLBACK 等事务控制语句，执行时会自动按数据库的能力放进事务'
        );
        error.code = 'DB_TX_CONTROL';
        throw error;
    }
    if (isReadOnlyStatement(statement, type)) return 'read';
    if (isChMutation(type, keyword, words)) return 'dml';
    return isDdl(type, keyword) ? 'ddl' : 'dml';
}

/** 危险语句：不带 WHERE 的 UPDATE、DELETE，删除对象或列，清空表。 */
function dangersOf(statement, type, words) {
    const keyword = firstKeyword(statement, type);
    const has = (w) => words.some((t) => t.word === w);
    const out = [];
    if (keyword === 'DELETE' && !has('WHERE')) out.push('delete-all');
    if (keyword === 'UPDATE' && !has('WHERE')) out.push('update-all');
    if (keyword === 'TRUNCATE') out.push('truncate');
    if (
        (keyword === 'DROP' || keyword === 'ALTER') &&
        DESTRUCTIVE_DROP.test(stripLiterals(statement, type))
    ) {
        out.push('drop');
    }
    return out;
}

const slice = (sql, from, to) => sql.slice(from, to ?? sql.length).trim();

/**
 * 估算影响行数：UPDATE、DELETE 换成同条件的 COUNT(*)，INSERT ... VALUES 直接数行数。
 * 多表更新、UPDATE ... FROM、DELETE ... USING 等写法返回 undefined，改用执行计划估算。
 */
function estimateOf(statement, type, { words, opens, commas }) {
    const keyword = firstKeyword(statement, type);
    const find = (w, after = -1) =>
        words.find((t) => t.word === w && t.start > after);
    const stopAt = (after, list) =>
        words.find((t) => t.start > after && list.includes(t.word))?.start;
    const tail = ['ORDER', 'LIMIT', 'RETURNING', 'SETTINGS'];
    const limitOf = (after) => {
        const limit = find('LIMIT', after);
        if (!limit) return undefined;
        const n = /^\s*(\d+)/.exec(statement.slice(limit.end));
        return n ? Number(n[1]) : undefined;
    };
    const count = (target, cond, after) => {
        if (!target || /[,]/.test(target)) return undefined;
        const limit = limitOf(after);
        return {
            sql: `SELECT COUNT(*) FROM ${target}${cond ? ` WHERE ${cond}` : ''}`,
            ...(limit !== undefined ? { limit } : {}),
        };
    };
    if (keyword === 'INSERT') {
        const values = find('VALUES');
        if (!values || find('SELECT', values.start)) return undefined;
        const end = stopAt(values.end, ['ON', 'RETURNING']) ?? statement.length;
        const rows = opens.filter((p) => p > values.end && p < end).length;
        return rows ? { rows } : undefined;
    }
    if (keyword === 'DELETE') {
        const del = words[0];
        const from = find('FROM');
        if (!from || words[1] !== from || del.word !== 'DELETE')
            return undefined;
        if (find('USING') || find('JOIN')) return undefined;
        const where = find('WHERE');
        const targetEnd = where?.start ?? stopAt(from.end, tail);
        const cond = where
            ? slice(statement, where.end, stopAt(where.end, tail))
            : '';
        return count(slice(statement, from.end, targetEnd), cond, from.end);
    }
    if (keyword === 'UPDATE') {
        const set = find('SET');
        if (!set || find('JOIN') || commas.some((p) => p < set.start))
            return undefined;
        if (find('FROM', set.end)) return undefined;
        const where = find('WHERE', set.end);
        const cond = where
            ? slice(statement, where.end, stopAt(where.end, tail))
            : '';
        return count(slice(statement, words[0].end, set.start), cond, set.end);
    }
    // ClickHouse 的 ALTER TABLE t DELETE / UPDATE ... WHERE
    if (keyword === 'ALTER' && type === 'clickhouse') {
        const table = find('TABLE');
        const op = words.find(
            (t) =>
                t.start > (table?.end ?? 0) &&
                (t.word === 'DELETE' || t.word === 'UPDATE')
        );
        const where = op && find('WHERE', op.end);
        if (!table || !where) return undefined;
        const targetEnd = stopAt(table.end, ['ON', 'DELETE', 'UPDATE']);
        return count(
            slice(statement, table.end, targetEnd),
            slice(statement, where.end, stopAt(where.end, ['SETTINGS'])),
            where.end
        );
    }
    return undefined;
}

// 同一组里的语句放在一个事务里；single 每条单独执行，不能回滚。
function txClass(type, statement, kind) {
    if (type === 'clickhouse') return 'single';
    if (implicitDdl(type)) return kind === 'ddl' ? 'single' : 'tx';
    if (type === 'cockroachdb') return kind === 'ddl' ? 'tx-ddl' : 'tx-dml';
    if (isPg(type))
        return PG_NO_TX.test(stripLiterals(statement, type)) ? 'single' : 'tx';
    if (type === 'sqlite')
        return /^\s*VACUUM\b/i.test(stripLiterals(statement, type))
            ? 'single'
            : 'tx';
    if (type === 'sql_server')
        return MSSQL_NO_TX.test(stripLiterals(statement, type))
            ? 'single'
            : 'tx';
    return 'single';
}

const SINGLE_NOTE = {
    clickhouse: 'ClickHouse 没有事务，执行后不能回滚',
    mysql: 'DDL 执行时会自动提交，不能回滚',
    mariadb: 'DDL 执行时会自动提交，不能回滚',
    postgresql: '这条语句不能放在事务里执行，不能回滚',
    cockroachdb: '这条语句不能放在事务里执行，不能回滚',
    sqlite: 'VACUUM 不能放在事务里执行，不能回滚',
    sql_server: '这条语句不能放在事务里执行，不能回滚',
    oracle: 'DDL 执行时会自动提交，不能回滚',
};

/**
 * 生成执行方案。sql 和 statements 二选一。forbidDrop 为真时（同步到数据库）
 * 有 DROP、TRUNCATE 就整体拒绝。
 */
function planWrite({ databaseType, sql, statements, forbidDrop = false }) {
    const type = databaseType;
    const sources = [];
    const list = Array.isArray(statements)
        ? statements.flatMap((s, i) =>
              splitStatements(String(s ?? ''), type).map((one) => {
                  sources.push(i);
                  return one;
              })
          )
        : splitStatements(String(sql ?? ''), type);
    if (list.length === 0) throw new Error('没有要执行的语句');
    const items = list.map((statement, index) => {
        const scan = scanTop(statement, type);
        const kind = classify(statement, type, scan.words);
        const dangers =
            kind === 'read' ? [] : dangersOf(statement, type, scan.words);
        const estimate =
            kind === 'dml' ? estimateOf(statement, type, scan) : undefined;
        return {
            index,
            ...(sources.length ? { source: sources[index] } : {}),
            statement,
            kind,
            dangers,
            ...(estimate ? { estimate } : {}),
            tx: txClass(type, statement, kind),
        };
    });
    if (
        forbidDrop &&
        items.some((s) =>
            s.dangers.some((d) => d === 'drop' || d === 'truncate')
        )
    ) {
        throw new Error('不执行 DROP / TRUNCATE 语句，请从列表中去掉');
    }
    const groups = [];
    for (const item of items) {
        const last = groups[groups.length - 1];
        if (item.tx !== 'single' && last && last.tx === item.tx) {
            last.indexes.push(item.index);
        } else {
            groups.push({ tx: item.tx, indexes: [item.index] });
        }
    }
    const shaped = groups.map((g) => ({
        transactional: g.tx !== 'single',
        indexes: g.indexes,
        ...(g.tx === 'single' ? { note: SINGLE_NOTE[type] } : {}),
    }));
    const statementsOut = items.map((item) => {
        const rest = { ...item };
        delete rest.tx;
        return {
            ...rest,
            group: shaped.findIndex((g) => g.indexes.includes(item.index)),
        };
    });
    const notes = [];
    if (type === 'clickhouse') {
        notes.push(
            'ClickHouse 没有事务：语句逐条执行并立即生效，出错时前面执行过的不能回滚'
        );
    } else if (shaped.every((g) => !g.transactional)) {
        notes.push(
            '这些语句不能放在事务里：逐条执行并立即生效，出错时前面执行过的不能回滚'
        );
    } else if (shaped.length > 1) {
        // 和界面一致：连续几条不能回滚的语句算一步。
        const steps = shaped.filter(
            (g, i) => g.transactional || i === 0 || shaped[i - 1].transactional
        ).length;
        notes.push(
            `分 ${steps} 步执行，每一步完成后就已生效；后面的步骤出错时，只回滚出错的那个事务${
                type === 'cockroachdb'
                    ? '（CockroachDB 的 DDL 和数据修改分开放在不同的事务里）'
                    : ''
            }`
        );
    } else if (shaped[0].transactional) {
        notes.push('全部语句在一个事务里执行，任何一条出错都会整体回滚');
    }
    return {
        databaseType: type,
        statements: statementsOut,
        groups: shaped,
        notes,
        rollbackable: shaped.every((g) => g.transactional),
        writes: items.some((s) => s.kind !== 'read'),
        dangers: [...new Set(items.flatMap((s) => s.dangers))],
    };
}

// 开始事务的语句；不在这里的数据库（如 ClickHouse）没有手动提交。
const BEGIN = {
    postgresql: 'BEGIN',
    cockroachdb: 'BEGIN',
    mysql: 'START TRANSACTION',
    mariadb: 'START TRANSACTION',
    sqlite: 'BEGIN',
    sql_server: 'BEGIN TRANSACTION',
    oracle: 'SET TRANSACTION READ WRITE',
};

const TX_OPEN = new Set(['BEGIN', 'START']);
const TX_CLOSE = new Set(['COMMIT', 'END', 'ROLLBACK', 'ABORT']);

/**
 * 查询标签手动提交时这条语句怎么处理：read 不开事务；tx 执行前要先开事务；
 * implicit 是执行时会先提交前面修改的 DDL（MySQL、MariaDB）；single 不能放进事务；
 * begin、end、control 是用户自己写的事务控制语句。
 */
function manualKind(statement, type) {
    const keyword = firstKeyword(statement, type);
    if (isTxControl(statement, type, keyword)) {
        if (type === 'sql_server' && MSSQL_SAVE.test(statement))
            return 'control';
        if (type === 'oracle' && ORACLE_SET_TX.test(statement)) return 'begin';
        if (TX_OPEN.has(keyword)) return 'begin';
        if (TX_CLOSE.has(keyword) && !/\bto\b/i.test(statement)) return 'end';
        return 'control';
    }
    if (isReadOnlyStatement(statement, type)) return 'read';
    const words = scanTop(statement, type).words;
    const kind =
        !isChMutation(type, keyword, words) && isDdl(type, keyword)
            ? 'ddl'
            : 'dml';
    if (txClass(type, statement, kind) !== 'single') return 'tx';
    return implicitDdl(type) && kind === 'ddl' ? 'implicit' : 'single';
}

/** 手动提交时，脚本里第一条会顺带提交前面未提交修改的语句；没有时返回 -1。 */
function implicitCommitAt(statements, type, open) {
    let pending = !!open;
    for (const [index, statement] of statements.entries()) {
        const kind = manualKind(statement, type);
        if (kind === 'implicit' && pending) return index;
        if (kind === 'tx' || kind === 'begin') pending = true;
        if (kind === 'end' || kind === 'implicit') pending = false;
    }
    return -1;
}

module.exports = {
    planWrite,
    scanTop,
    estimateOf,
    dangersOf,
    classify,
    manualKind,
    implicitCommitAt,
    BEGIN,
};
