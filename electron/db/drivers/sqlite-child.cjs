// SQLite 会话的执行进程：用 Electron 自带的 Node 运行 node:sqlite。
// node:sqlite 没有中断查询的方法，所以放在子进程里，取消时由主进程结束这个进程。
// 每个回复都带上当前是否在事务里，主进程据此判断事务状态，不用另外询问。
const fs = require('node:fs');
const { DatabaseSync, constants } = require('node:sqlite');
const { READ_PRAGMAS } = require('../sqlite-pragmas.cjs');

const BUSY_TIMEOUT_MS = 5000;
let db = null;
const cursors = new Map();

// 只读连接拒绝的操作：写数据、改结构、ATTACH 别的文件、改设置的 PRAGMA。
const WRITE_ACTIONS = new Set(
    [
        'SQLITE_INSERT',
        'SQLITE_UPDATE',
        'SQLITE_DELETE',
        'SQLITE_CREATE_INDEX',
        'SQLITE_CREATE_TABLE',
        'SQLITE_CREATE_TEMP_INDEX',
        'SQLITE_CREATE_TEMP_TABLE',
        'SQLITE_CREATE_TEMP_TRIGGER',
        'SQLITE_CREATE_TEMP_VIEW',
        'SQLITE_CREATE_TRIGGER',
        'SQLITE_CREATE_VIEW',
        'SQLITE_CREATE_VTABLE',
        'SQLITE_DROP_INDEX',
        'SQLITE_DROP_TABLE',
        'SQLITE_DROP_TEMP_INDEX',
        'SQLITE_DROP_TEMP_TABLE',
        'SQLITE_DROP_TEMP_TRIGGER',
        'SQLITE_DROP_TEMP_VIEW',
        'SQLITE_DROP_TRIGGER',
        'SQLITE_DROP_VIEW',
        'SQLITE_DROP_VTABLE',
        'SQLITE_ALTER_TABLE',
        'SQLITE_REINDEX',
        'SQLITE_ANALYZE',
        'SQLITE_ATTACH',
        'SQLITE_DETACH',
    ]
        .map((name) => constants[name])
        .filter((code) => code !== undefined)
);

function openFile({ file, readOnly }) {
    if (!fs.existsSync(file)) {
        throw Object.assign(new Error(`找不到数据库文件：${file}`), {
            code: 'SQLITE_NOT_FOUND',
        });
    }
    db = new DatabaseSync(file, {
        readOnly: !!readOnly,
        timeout: BUSY_TIMEOUT_MS,
    });
    if (readOnly) {
        db.setAuthorizer((action, arg1, arg2) => {
            if (WRITE_ACTIONS.has(action)) return constants.SQLITE_DENY;
            // 不带值的 PRAGMA 和查结构的 PRAGMA 放行，其他带值的是改设置。
            if (
                action === constants.SQLITE_PRAGMA &&
                arg2 !== null &&
                arg2 !== undefined &&
                !READ_PRAGMAS.has(String(arg1).toLowerCase())
            )
                return constants.SQLITE_DENY;
            return constants.SQLITE_OK;
        });
    }
}

// 安全范围内的整数转成数字，超出的转成文字，避免丢精度。
const SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const value = (v) =>
    typeof v === 'bigint'
        ? v <= SAFE && v >= -SAFE
            ? Number(v)
            : String(v)
        : v;
const row = (r) => r.map(value);

const columnsOf = (statement) =>
    statement.columns().map((c) => ({ name: c.name, type: c.type ?? null }));

function prepare(sql) {
    const statement = db.prepare(sql);
    statement.setReturnArrays(true);
    statement.setReadBigInts(true);
    return statement;
}

const ops = {
    open: openFile,
    // 一条语句，返回全部结果
    query({ sql }) {
        const statement = prepare(sql);
        const columns = columnsOf(statement);
        if (!columns.length) {
            const { changes } = statement.run();
            return { columns, rows: [], affectedRows: Number(changes) };
        }
        return { columns, rows: statement.all().map(row) };
    },
    command({ sql }) {
        db.exec(sql);
    },
    openCursor({ id, sql }) {
        const statement = prepare(sql);
        const columns = columnsOf(statement);
        if (!columns.length) {
            const { changes } = statement.run();
            return { columns, affectedRows: Number(changes), done: true };
        }
        cursors.set(id, statement.iterate());
        return { columns, done: false };
    },
    read({ id, n }) {
        const iterator = cursors.get(id);
        if (!iterator) return { rows: [], done: true };
        const rows = [];
        while (rows.length < n) {
            const next = iterator.next();
            if (next.done) {
                cursors.delete(id);
                return { rows, done: true };
            }
            rows.push(row(next.value));
        }
        return { rows, done: false };
    },
    closeCursor({ id }) {
        const iterator = cursors.get(id);
        cursors.delete(id);
        iterator?.return?.();
    },
};

function errorOf(error) {
    const errcode = error?.errcode;
    // 5 SQLITE_BUSY、6 SQLITE_LOCKED（含扩展码的低 8 位）
    const busy =
        (typeof errcode === 'number' && [5, 6].includes(errcode & 0xff)) ||
        /database is locked|database table is locked/i.test(
            String(error?.message ?? '')
        );
    return {
        message: busy
            ? `数据库文件被其他程序占用（锁定），等待数秒后仍未释放。请关闭占用它的程序或稍后重试。\n（原始错误：${error?.message}）`
            : /not authorized/i.test(String(error?.message ?? ''))
              ? `只读连接不能执行写操作。\n（原始错误：${error?.message}）`
              : String(error?.message ?? error),
        code: busy ? 'SQLITE_BUSY' : (error?.code ?? undefined),
    };
}

process.on('message', (message) => {
    const { seq, op, args } = message ?? {};
    let reply;
    try {
        if (!ops[op]) throw new Error(`未知操作：${op}`);
        const result = ops[op](args ?? {});
        reply = { seq, ok: true, result };
    } catch (error) {
        reply = { seq, ok: false, error: errorOf(error) };
    }
    reply.inTx = !!db?.isTransaction;
    process.send(reply);
});

process.on('disconnect', () => {
    try {
        db?.close();
    } finally {
        process.exit(0);
    }
});
