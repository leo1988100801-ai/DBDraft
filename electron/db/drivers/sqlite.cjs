// SQLite：每个会话一个子进程（sqlite-child.cjs），连接信息里的 host 是数据库文件路径。
// 取消时结束子进程，下次执行自动重新打开文件；事务里取消时，SQLite 靠日志回滚未提交的修改。
const path = require('node:path');
const { fork } = require('node:child_process');
const { splitStatements } = require('../sql-split.cjs');
const { QUERY_TIMEOUT_MS } = require('../connection.cjs');

const START_TIMEOUT_MS = 10000;

// 打包后子进程脚本在 app.asar.unpacked 里，asar 里的脚本不能直接作为子进程启动。
const childScript = () =>
    path
        .join(__dirname, 'sqlite-child.cjs')
        .replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');

function sqliteKind(type, sample) {
    const t = String(type ?? '').toUpperCase();
    if (!t) {
        if (typeof sample === 'number') return 'number';
        if (sample instanceof Uint8Array) return 'binary';
        return 'text';
    }
    if (/INT|REAL|FLOA|DOUB|NUM|DEC/.test(t)) return 'number';
    if (/BOOL/.test(t)) return 'number';
    if (/BLOB/.test(t)) return 'binary';
    if (/DATE|TIME/.test(t)) return 'time';
    return 'text';
}

const toColumns = (columns, rows = []) =>
    columns.map((c, i) => ({
        name: c.name,
        kind: sqliteKind(
            c.type,
            rows.find((r) => r[i] !== null && r[i] !== undefined)?.[i]
        ),
    }));

const cancelledError = () =>
    Object.assign(new Error('查询已取消'), { code: 'SQLITE_CANCELLED' });

// 子进程和它上面的请求。kill 后这个对象作废，下次请求另起一个。
function startChild(conn) {
    const child = fork(childScript(), [], {
        execPath: process.execPath,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        serialization: 'advanced',
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        windowsHide: true,
    });
    const pending = new Map();
    let seq = 0;
    let stderr = '';
    const state = { child, inTx: false, exited: false, killedReason: null };
    state.exit = new Promise((resolve) => child.once('exit', resolve));
    child.stderr?.on('data', (chunk) => {
        stderr = (stderr + chunk).slice(-2000);
    });
    child.on('message', (reply) => {
        const waiter = pending.get(reply?.seq);
        if (!waiter) return;
        pending.delete(reply.seq);
        state.inTx = !!reply.inTx;
        if (reply.ok) {
            waiter.resolve(reply.result);
        } else {
            waiter.reject(
                Object.assign(new Error(reply.error?.message), {
                    code: reply.error?.code,
                })
            );
        }
    });
    const failAll = (makeError) => {
        for (const waiter of pending.values()) waiter.reject(makeError());
        pending.clear();
    };
    child.on('exit', (code) => {
        state.exited = true;
        state.inTx = false;
        failAll(() =>
            state.killedReason === 'cancel'
                ? cancelledError()
                : Object.assign(
                      new Error(
                          `SQLite 执行进程意外退出（退出码 ${code}）${stderr.trim() ? `：${stderr.trim()}` : ''}`
                      ),
                      { code: 'SQLITE_CHILD_EXIT' }
                  )
        );
    });
    child.on('error', (error) => {
        state.exited = true;
        failAll(() => error);
    });
    state.call = (op, args, timeoutMs) =>
        new Promise((resolve, reject) => {
            if (state.exited) {
                reject(
                    state.killedReason === 'cancel'
                        ? cancelledError()
                        : Object.assign(new Error('SQLite 执行进程已退出'), {
                              code: 'SQLITE_CHILD_EXIT',
                          })
                );
                return;
            }
            seq += 1;
            const id = seq;
            const timer =
                timeoutMs &&
                setTimeout(() => {
                    if (!pending.has(id)) return;
                    pending.delete(id);
                    reject(new Error(`执行超时（${timeoutMs / 1000} 秒）`));
                    state.kill('timeout');
                }, timeoutMs);
            pending.set(id, {
                resolve: (v) => {
                    if (timer) clearTimeout(timer);
                    resolve(v);
                },
                reject: (e) => {
                    if (timer) clearTimeout(timer);
                    reject(e);
                },
            });
            child.send({ seq: id, op, args });
        });
    state.kill = (reason) => {
        if (state.exited) return;
        state.killedReason = reason;
        child.kill();
    };
    return state
        .call(
            'open',
            { file: conn.host, readOnly: !!conn.readOnly },
            START_TIMEOUT_MS
        )
        .then(() => state)
        .catch((error) => {
            state.kill('open-failed');
            throw error;
        });
}

async function openSession(conn) {
    if (!conn.host) throw new Error('请选择数据库文件');
    let current = await startChild(conn);
    let starting = null;
    let closed = false;
    let cursorSeq = 0;
    const self = {};

    // 被取消结束的子进程在下次请求时重新启动。
    const ensure = async () => {
        if (closed) throw new Error('连接已关闭');
        if (!current.exited) return current;
        starting ??= startChild(conn).finally(() => {
            starting = null;
        });
        current = await starting;
        return current;
    };
    const call = async (op, args, timeoutMs = QUERY_TIMEOUT_MS) =>
        (await ensure()).call(op, args, timeoutMs);

    Object.assign(self, {
        // 用户取消结束的子进程不算断开，下次自动重开；意外退出才算。
        alive: () =>
            !closed &&
            (!current.exited ||
                current.killedReason === 'cancel' ||
                current.killedReason === 'timeout'),
        inTransaction: async () => !current.exited && current.inTx,
        cancel: async () => {
            if (current.exited) return;
            const lostTx = current.inTx;
            current.kill('cancel');
            if (lostTx) {
                self.onTransactionLost?.('取消时结束了执行进程，SQLite 已回滚');
                self.txLogId = undefined;
            }
        },
        query: async (sql) => {
            const sets = [];
            for (const statement of splitStatements(sql, 'sqlite')) {
                const set = await call('query', { sql: statement });
                sets.push({
                    columns: toColumns(set.columns, set.rows),
                    rows: set.rows,
                    affectedRows: set.affectedRows,
                });
            }
            return sets;
        },
        command: async (sql) => {
            await call('command', { sql });
        },
        // 游标按需从子进程取一批，不把整个结果读进内存。
        // 不设超时：用户翻页可能很慢。
        openCursor: async (sql) => {
            cursorSeq += 1;
            const id = cursorSeq;
            const owner = await ensure();
            const opened = await owner.call('openCursor', { id, sql }, 0);
            let columns = opened.columns;
            let kinds = null;
            let done = !!opened.done;
            return {
                get columns() {
                    return kinds ?? toColumns(columns);
                },
                affectedRows: opened.affectedRows,
                read: async (n) => {
                    if (done) return { rows: [], done: true };
                    const batch = await owner.call('read', { id, n }, 0);
                    if (!kinds) kinds = toColumns(columns, batch.rows);
                    done = batch.done;
                    return batch;
                },
                close: async () => {
                    if (done || owner.exited) return;
                    done = true;
                    await owner.call('closeCursor', { id }, 0).catch(() => {});
                },
            };
        },
        // 等子进程退出后再返回，之后文件不再被占用。
        close: async () => {
            closed = true;
            if (current.exited) return;
            current.kill('close');
            await Promise.race([
                current.exit,
                new Promise((resolve) => setTimeout(resolve, 2000)),
            ]);
        },
    });
    return self;
}

module.exports = { openSession, sqliteKind };
