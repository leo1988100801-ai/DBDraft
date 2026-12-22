// 带参数但只读的 SQLite PRAGMA（参数是表名、索引名等，不是设置值）。
// 其他 PRAGMA 带值（= 值 或 (值)）就是改设置，只读连接不放行。
const READ_PRAGMAS = new Set([
    'table_info',
    'table_xinfo',
    'table_list',
    'index_list',
    'index_info',
    'index_xinfo',
    'foreign_key_list',
    'foreign_key_check',
    'integrity_check',
    'quick_check',
    'collation_list',
    'function_list',
    'module_list',
    'pragma_list',
    'database_list',
    'compile_options',
]);

module.exports = { READ_PRAGMAS };
