// 只读连接的语句检查（第一道防线，第二道是数据库端的会话只读）。
// 先用 node-sql-parser 解析：每条语句都是查询、CTE 里没有写操作、没有 INTO 和加锁读才放行。
// 解析不了的语句（ClickHouse 方言、EXPLAIN 等）用词法检查兜底：
// 去掉注释和字符串后以查询类关键字开头，且不含写操作关键字。
const { Parser: PgParser } = require('node-sql-parser/build/postgresql');
const { Parser: MySQLParser } = require('node-sql-parser/build/mysql');
const { Parser: MariaDBParser } = require('node-sql-parser/build/mariadb');
const { Parser: SQLiteParser } = require('node-sql-parser/build/sqlite');
const {
    Parser: TransactSQLParser,
} = require('node-sql-parser/build/transactsql');
const { skipComment, skipQuoted, firstKeyword } = require('./sql-split.cjs');
const { READ_PRAGMAS } = require('./sqlite-pragmas.cjs');

// ClickHouse 没有对应语法，按 MySQL 语法解析，解析不了再走词法检查。
const parsers = {
    postgresql: [new PgParser(), 'PostgresQL'],
    cockroachdb: [new PgParser(), 'PostgresQL'],
    mysql: [new MySQLParser(), 'MySQL'],
    mariadb: [new MariaDBParser(), 'MariaDB'],
    clickhouse: [new MySQLParser(), 'MySQL'],
    sqlite: [new SQLiteParser(), 'sqlite'],
    sql_server: [new TransactSQLParser(), 'transactsql'],
};

// SQLite 的 PRAGMA：不带值或查结构的只读，带 = 值或其他带参数的是改设置。
function sqlitePragmaReadOnly(sql) {
    const body = stripLiterals(sql, 'sqlite').trim().replace(/;\s*$/, '');
    if (body.includes(';')) return false;
    const match = /^PRAGMA\s+(?:\w+\s*\.\s*)?(\w+)\s*(=|\()?/i.exec(body);
    if (!match) return false;
    if (match[2] === '=') return false;
    return !match[2] || READ_PRAGMAS.has(match[1].toLowerCase());
}

const READ_TYPES = new Set(['select', 'show', 'desc']);

function isReadOnlyAst(stmt) {
    if (!stmt || !READ_TYPES.has(stmt.type)) return false;
    if (stmt.type !== 'select') return true;
    if (stmt.into && (stmt.into.expr || stmt.into.position)) return false;
    if (stmt.locking_read || stmt.for_update || stmt.lock) return false;
    for (const cte of stmt.with ?? []) {
        if (!isReadOnlyAst(cte.stmt?.ast ?? cte.stmt)) return false;
    }
    if (stmt._next && !isReadOnlyAst(stmt._next)) return false;
    return true;
}

// 注释换成空格，字符串和带引号的标识符换成空的引号，只留下语句结构。
function stripLiterals(sql, type) {
    let out = '';
    let i = 0;
    while (i < sql.length) {
        const comment = skipComment(sql, i, type);
        if (comment !== -1) {
            out += ' ';
            i = comment;
            continue;
        }
        const quoted = skipQuoted(sql, i, type);
        if (quoted !== -1) {
            out += "''";
            i = quoted;
            continue;
        }
        out += sql[i];
        i += 1;
    }
    return out;
}

const LEX_READ_KEYWORDS = new Set([
    'SELECT',
    'WITH',
    'SHOW',
    'DESCRIBE',
    'DESC',
    'EXPLAIN',
    'EXISTS',
]);
const LEX_FORBIDDEN =
    /\b(insert|update|delete|drop|truncate|alter|create|grant|revoke|replace|merge|call|do|copy|lock|set|into|outfile|dumpfile|for\s+(update|share|no\s+key\s+update|key\s+share)|analyze|optimize|system|kill|attach|detach|rename|vacuum|commit|rollback|begin|start|load|exec|execute|dbcc|backup|restore|shutdown|bulk|waitfor|updatetext|writetext)\b/i;

function lexicalReadOnly(sql, type) {
    const body = stripLiterals(sql, type).trim().replace(/;\s*$/, '');
    if (body.includes(';')) return false;
    return (
        LEX_READ_KEYWORDS.has(firstKeyword(body, type)) &&
        !LEX_FORBIDDEN.test(body)
    );
}

// 这些函数会另开一条连接执行，不受当前会话只读的限制。
const OTHER_CONNECTION_FUNCTIONS =
    /\b(dblink\w*|openquery|openrowset|opendatasource)\s*\(/i;

function isReadOnlyStatement(sql, type) {
    if (OTHER_CONNECTION_FUNCTIONS.test(stripLiterals(sql, type))) return false;
    if (type === 'sqlite' && firstKeyword(sql, type) === 'PRAGMA')
        return sqlitePragmaReadOnly(sql);
    // EXPLAIN 解析器不认，直接走词法检查：不带 ANALYZE 且内层是查询才放行。
    // node-sql-parser 没有 Oracle 方言，也只做词法检查。
    if (firstKeyword(sql, type) === 'EXPLAIN' || type === 'oracle')
        return lexicalReadOnly(sql, type);
    const [parser, database] = parsers[type] ?? parsers.postgresql;
    let ast;
    try {
        ast = parser.astify(sql, { database });
    } catch {
        return lexicalReadOnly(sql, type);
    }
    const list = Array.isArray(ast) ? ast : [ast];
    return list.length > 0 && list.every(isReadOnlyAst);
}

const preview = (sql) => {
    const flat = sql.replace(/\s+/g, ' ').trim();
    return flat.length > 80 ? `${flat.slice(0, 80)}…` : flat;
};

// 有任何一条不是只读语句就整体拒绝，一条都不执行。
function assertReadOnly(statements, type) {
    const index = statements.findIndex((s) => !isReadOnlyStatement(s, type));
    if (index === -1) return;
    const position =
        statements.length > 1 ? `第 ${index + 1} 条语句` : '该语句';
    const error = new Error(
        `该连接为只读，${position}不能执行：${preview(statements[index])}\n只读连接只能执行查询（SELECT、SHOW、DESCRIBE、不带 ANALYZE 的 EXPLAIN 等），整段脚本均未执行。`
    );
    error.code = 'DB_READ_ONLY';
    error.statementIndex = index;
    throw error;
}

module.exports = {
    isReadOnlyStatement,
    lexicalReadOnly,
    assertReadOnly,
    stripLiterals,
};
