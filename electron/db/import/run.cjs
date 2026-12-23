// 导入数据：把 CSV、Excel 的行写进已有的表。
// - 文件只能由主进程弹出的打开对话框选择，界面拿到的是凭据；
// - 整个文件放在一个事务里，分批生成多行 INSERT；默认出错全部回滚，并找出出错的行；
// - “跳过出错的行”：每批前设保存点，批里出错时退回保存点、逐行重试，出错的行写到单独的 CSV；
// - ClickHouse 没有事务：按批写入，出错或取消时已写入的批次保留。
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { runInTab, cancelTab, closeTab } = require('../sessions.cjs');
const { explainAuthError } = require('../connection.cjs');
const { BEGIN } = require('../write-plan.cjs');
const { checkConfirm } = require('../write-exec.cjs');
const {
    readTableInfo,
    targetName,
    dialectOf,
    quoteIdent,
    textLiteral,
    NO_EDIT,
} = require('../table-edit.cjs');
const { readCsv, detectCsv } = require('./csv-read.cjs');
const { readXlsx, listSheets } = require('./xlsx-read.cjs');
const { columnKind, convertValue } = require('./values.cjs');

const PREVIEW_ROWS = 20;
const BATCH_ROWS = { mssql: 1000, ora: 100, ch: 1000 };
const DEFAULT_BATCH_ROWS = 500;
const BATCH_SQL_CHARS = 1024 * 1024;
const PROGRESS_MS = 300;
const MAX_FILES = 50;
const MAX_COLUMNS = 1000;

const files = new Map();
const jobs = new Map();
const finished = new Map();

const jobKey = (owner, jobId) => `${owner}/${jobId}`;

function formatOf(file) {
    const ext = path.extname(file).toLowerCase();
    if (ext === '.xlsx' || ext === '.xlsm') return 'xlsx';
    if (ext === '.xls') {
        throw new Error(
            '不支持旧版的 .xls 文件，请在 Excel 里另存为 .xlsx 或 CSV 后再导入'
        );
    }
    return 'csv';
}

/** 弹出打开对话框选文件，返回凭据；取消时返回 null。 */
async function chooseImportFile({ owner, dialog, win, defaultDir }) {
    const result = await dialog.showOpenDialog(win, {
        title: '选择要导入的文件',
        defaultPath: defaultDir,
        properties: ['openFile'],
        filters: [
            {
                name: 'CSV 或 Excel',
                extensions: ['csv', 'tsv', 'txt', 'xlsx', 'xlsm'],
            },
            { name: '所有文件', extensions: ['*'] },
        ],
    });
    const file = result.canceled ? undefined : result.filePaths?.[0];
    if (!file) return null;
    const format = formatOf(file);
    const token = randomUUID();
    files.set(token, { owner, file, format });
    if (files.size > MAX_FILES) files.delete(files.keys().next().value);
    const { size } = await fs.promises.stat(file);
    return {
        token,
        name: path.basename(file),
        dir: path.dirname(file),
        format,
        size,
    };
}

/** 测试和命令行用：直接登记一个文件。 */
function registerImportFile(owner, file) {
    const token = randomUUID();
    files.set(token, { owner, file, format: formatOf(file) });
    return token;
}

function fileOf(owner, token) {
    const entry = files.get(String(token ?? ''));
    if (!entry || entry.owner !== owner)
        throw new Error('请重新选择要导入的文件');
    return entry;
}

function sourceOptions(raw) {
    return {
        sheet:
            typeof raw?.sheet === 'string' && raw.sheet ? raw.sheet : undefined,
        encoding: typeof raw?.encoding === 'string' ? raw.encoding : 'auto',
        delimiter: typeof raw?.delimiter === 'string' ? raw.delimiter : 'auto',
        header: raw?.header !== false,
        emptyAsNull: raw?.emptyAsNull !== false,
    };
}

const readSource = (entry, options) =>
    entry.format === 'xlsx'
        ? readXlsx(entry.file, { sheet: options.sheet })
        : readCsv(entry.file, options);

/** 读出前几行（含列名行）后停下。 */
async function readHead(entry, options, count) {
    const rows = [];
    const source = readSource(entry, options);
    try {
        for await (const batch of source) {
            for (const row of batch) {
                rows.push(row);
                if (rows.length >= count) return rows;
            }
        }
        return rows;
    } finally {
        await source.return?.();
    }
}

const headerNames = (first, width, header) =>
    Array.from({ length: width }, (_, i) => {
        const name = header ? String(first?.values[i] ?? '').trim() : '';
        return name || `第 ${i + 1} 列`;
    });

// ---- 表的列 ----

async function chInfo(session, table, connection) {
    const db = table.database || connection?.database;
    const dbExpr = db ? textLiteral('mysql', db) : 'currentDatabase()';
    const name = textLiteral('mysql', table.name);
    const [rel] =
        (
            await session.query(
                `SELECT engine, database FROM system.tables WHERE database = ${dbExpr} AND name = ${name}`
            )
        )[0]?.rows ?? [];
    if (!rel) return { reason: '找不到这张表，可能已被删除或改名' };
    if (/View$/.test(String(rel[0]))) return { reason: '视图不能导入数据' };
    const columns = (
        (
            await session.query(
                `SELECT name, type, default_kind FROM system.columns WHERE database = ${dbExpr} AND table = ${name} ORDER BY position`
            )
        )[0]?.rows ?? []
    ).map(([col, type, defaultKind]) => ({
        name: String(col),
        type: String(type ?? ''),
        notNull: !/^Nullable\(/.test(String(type ?? '')),
        ...(defaultKind === 'MATERIALIZED' || defaultKind === 'ALIAS'
            ? { readOnly: '由数据库计算的列' }
            : {}),
    }));
    return { database: String(rel[1]), columns };
}

const dialectFor = (databaseType) =>
    databaseType === 'clickhouse' ? 'ch' : dialectOf(databaseType);

/** 能否导入、表的列（带大类）。用只读的临时会话。 */
async function importTableInfo({ owner, databaseType, connection, table }) {
    const dialect = dialectFor(databaseType);
    if (!dialect)
        return { importable: false, reason: '这种数据库暂不支持导入数据' };
    if (connection?.readOnly)
        return { importable: false, reason: '只读连接，不能导入数据' };
    if (!table?.name) return { importable: false, reason: '没有指定表' };
    const tabId = `import-info-${randomUUID()}`;
    try {
        const info = await runInTab(
            {
                owner,
                tabId,
                databaseType,
                connection: { ...connection, readOnly: true },
            },
            (session) =>
                dialect === 'ch'
                    ? chInfo(session, table, connection)
                    : readTableInfo(session, databaseType, table, connection)
        );
        if (info.reason) {
            return {
                importable: false,
                reason: info.reason.replace('不能编辑', '不能导入数据'),
            };
        }
        const columns = info.columns.map((c) => ({
            name: c.name,
            type: c.type,
            notNull: !!c.notNull,
            kind: columnKind(dialect, c.type),
            ...(c.readOnly
                ? { readOnly: c.readOnly }
                : dialect !== 'ch' && NO_EDIT[dialect].test(c.type)
                  ? { readOnly: '这种类型不支持导入' }
                  : {}),
        }));
        return {
            importable: true,
            transactional: dialect !== 'ch',
            target: targetName(
                dialect === 'ch' ? 'mysql' : dialect,
                table,
                info
            ),
            columns,
            ...(info.noBackslashEscapes ? { noBackslashEscapes: true } : {}),
        };
    } catch (error) {
        throw explainAuthError(error);
    } finally {
        await closeTab(owner, tabId).catch(() => {});
    }
}

// ---- 映射和转换 ----

/** 同名列自动对上（不区分大小写）；没有列名行时按位置对上。 */
function autoMapping(columns, header, hasHeader) {
    const used = new Set();
    const index = new Map();
    header.forEach((name, i) => {
        const key = name.trim().toLowerCase();
        if (!index.has(key)) index.set(key, i);
    });
    let position = 0;
    return columns
        .filter((c) => !c.readOnly)
        .map((c) => {
            let source = hasHeader
                ? index.get(c.name.toLowerCase())
                : position++;
            if (
                source !== undefined &&
                (source >= header.length || used.has(source))
            )
                source = undefined;
            if (source !== undefined) used.add(source);
            return { column: c.name, source: source ?? null };
        });
}

function checkMapping(columns, mapping, width) {
    const byName = new Map(columns.map((c) => [c.name, c]));
    const out = [];
    for (const m of Array.isArray(mapping) ? mapping : []) {
        if (m?.source === null || m?.source === undefined) continue;
        const column = byName.get(String(m.column));
        if (!column)
            throw new Error(`表里没有列 ${m.column}，请重新读取表结构`);
        if (column.readOnly)
            throw new Error(`列 ${column.name} 不能导入：${column.readOnly}`);
        const source = Number(m.source);
        if (
            !Number.isInteger(source) ||
            source < 0 ||
            source >= Math.max(width, MAX_COLUMNS)
        ) {
            throw new Error(`列 ${column.name} 对应的文件列无效`);
        }
        if (out.some((o) => o.column.name === column.name)) {
            throw new Error(`列 ${column.name} 映射了两次`);
        }
        out.push({ column, source });
    }
    if (!out.length) throw new Error('至少要给一列选择对应的文件列');
    return out;
}

/** 一行转成 VALUES 里的一组；有不合法的值时返回第一个错误。 */
function convertRow(dialect, mapped, values, options) {
    const sql = [];
    for (const { column, source } of mapped) {
        const result = convertValue(dialect, column, values[source], options);
        if (result.error)
            return { error: `列 ${column.name}：${result.error}` };
        sql.push(result.sql);
    }
    return { sql: `(${sql.join(', ')})` };
}

/** 预览：文件的前 20 行、工作表和编码；给了表时附上表的列、映射和每行的检查结果。 */
async function previewImport({
    owner,
    token,
    options: rawOptions,
    databaseType,
    info,
    mapping,
}) {
    const entry = fileOf(owner, token);
    const options = sourceOptions(rawOptions);
    const out = { format: entry.format, name: path.basename(entry.file) };
    if (entry.format === 'xlsx') {
        out.sheets = await listSheets(entry.file);
        out.sheet = options.sheet ?? out.sheets[0];
        options.sheet = out.sheet;
    } else {
        const detected = await detectCsv(entry.file, options);
        out.encoding = detected.encoding;
        out.delimiter = detected.delimiter;
    }
    const head = await readHead(
        entry,
        options,
        PREVIEW_ROWS + (options.header ? 1 : 0)
    );
    const width = Math.min(
        MAX_COLUMNS,
        head.reduce((n, r) => Math.max(n, r.values.length), 0)
    );
    out.header = headerNames(head[0], width, options.header);
    out.rows = (options.header ? head.slice(1) : head).map((r) => ({
        line: r.line,
        values: Array.from({ length: width }, (_, i) =>
            String(r.values[i] ?? '')
        ),
    }));
    if (info?.columns) {
        const dialect = dialectFor(databaseType);
        out.mapping =
            Array.isArray(mapping) && mapping.length
                ? mapping
                : autoMapping(info.columns, out.header, options.header);
        let mapped = [];
        try {
            mapped = checkMapping(info.columns, out.mapping, width);
        } catch (error) {
            out.mappingError = error.message;
        }
        out.checks = out.rows.map((r) =>
            mapped
                .map(({ column, source }) => {
                    const result = convertValue(
                        dialect,
                        column,
                        r.values[source],
                        {
                            emptyAsNull: options.emptyAsNull,
                        }
                    );
                    return result.error
                        ? { column: column.name, error: result.error }
                        : null;
                })
                .filter(Boolean)
        );
    }
    return out;
}

// ---- 执行 ----

const SAVEPOINT = 'dbdraft_import';
const savepointSql = {
    set: (dialect) =>
        dialect === 'mssql'
            ? `SAVE TRANSACTION ${SAVEPOINT}`
            : `SAVEPOINT ${SAVEPOINT}`,
    back: (dialect) =>
        dialect === 'mssql'
            ? `ROLLBACK TRANSACTION ${SAVEPOINT}`
            : `ROLLBACK TO SAVEPOINT ${SAVEPOINT}`,
    // 同名保存点会一层层嵌套，设新的之前先释放旧的；SQL Server、Oracle 没有释放。
    release: (dialect) =>
        dialect === 'mssql' || dialect === 'ora'
            ? null
            : `RELEASE SAVEPOINT ${SAVEPOINT}`,
};
// 这些驱动一次可以发多条语句：设保存点和 INSERT 合成一次往返。
const MULTI = new Set(['pg', 'mysql', 'mssql']);

function insertSql(dialect, target, mapped, groups) {
    const cols = mapped
        .map(({ column }) =>
            quoteIdent(dialect === 'ch' ? 'mysql' : dialect, column.name)
        )
        .join(', ');
    if (dialect === 'ora') {
        return `INSERT ALL\n${groups.map((g) => `INTO ${target} (${cols}) VALUES ${g}`).join('\n')}\nSELECT 1 FROM DUAL`;
    }
    return `INSERT INTO ${target} (${cols}) VALUES\n${groups.join(',\n')}`;
}

function csvCell(value) {
    const s = String(value ?? '');
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const stamp = () => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/** 出错的行写进 CSV（UTF-8 带 BOM，Excel 能直接打开）：原来的各列，加上行号和原因。 */
function createErrorFile(sourceFile, header, fallbackDir) {
    const base = path.basename(sourceFile, path.extname(sourceFile));
    const name = `${base}-出错的行-${stamp()}.csv`;
    let file = path.join(path.dirname(sourceFile), name);
    let fd;
    try {
        fd = fs.openSync(file, 'wx');
    } catch (error) {
        if (!fallbackDir) throw error;
        file = path.join(fallbackDir, name);
        fd = fs.openSync(file, 'wx');
    }
    fs.writeSync(
        fd,
        `\uFEFF${[...header, '行号', '出错原因'].map(csvCell).join(',')}\r\n`
    );
    let count = 0;
    return {
        file,
        get count() {
            return count;
        },
        write(row, reason) {
            const values = Array.from(
                { length: header.length },
                (_, i) => row.values[i] ?? ''
            );
            fs.writeSync(
                fd,
                `${[...values, row.line, reason].map(csvCell).join(',')}\r\n`
            );
            count += 1;
        },
        close() {
            fs.closeSync(fd);
        },
    };
}

const firstLine = (message) =>
    String(message ?? '')
        .split('\n')[0]
        .slice(0, 500);

/**
 * 执行导入。mode：all（默认，出错全部回滚）或 skip（跳过出错的行）。
 * 返回 { status: done | failed | cancelled, read, imported, skipped, rolledBack, errorFile?, error? }。
 */
async function runImport({
    owner,
    jobId,
    token,
    databaseType,
    connection,
    guard,
    confirm,
    table,
    options: rawOptions,
    mapping,
    mode,
    fallbackDir,
    onProgress = () => {},
    log,
}) {
    const entry = fileOf(owner, token);
    const options = sourceOptions(rawOptions);
    const dialect = dialectFor(databaseType);
    const skipMode = mode === 'skip';
    checkConfirm({ connection, guard, confirm, plan: { dangers: [] } });
    const key = jobKey(owner, jobId);
    if (jobs.has(key)) throw new Error('导入任务已存在');
    const job = { cancelled: false, tabId: `import-${jobId}` };
    jobs.set(key, job);
    const started = Date.now();
    const state = { read: 0, imported: 0, skipped: 0 };
    let lastProgress = 0;
    const progress = (force) => {
        const now = Date.now();
        if (force || now - lastProgress >= PROGRESS_MS) {
            lastProgress = now;
            onProgress({ ...state });
        }
    };
    let errors = null;
    let info;
    let mapped;
    let header = [];
    const result = { status: 'done', rolledBack: false };
    try {
        info = await importTableInfo({
            owner,
            databaseType,
            connection,
            table,
        });
        if (!info.importable) throw new Error(info.reason);
        const transactional = info.transactional;
        const target = info.target;
        const convertOptions = {
            emptyAsNull: options.emptyAsNull,
            noBackslashEscapes: info.noBackslashEscapes,
        };
        const maxRows = BATCH_ROWS[dialect] ?? DEFAULT_BATCH_ROWS;
        await runInTab(
            {
                owner,
                tabId: job.tabId,
                databaseType,
                connection: { ...connection, readOnly: false },
            },
            async (session) => {
                let open = false;
                const failRow = (row, reason) => {
                    if (!skipMode) {
                        throw Object.assign(
                            new Error(`第 ${row.line} 行，${reason}`),
                            {
                                importLine: row.line,
                            }
                        );
                    }
                    if (!errors)
                        errors = createErrorFile(
                            entry.file,
                            header,
                            fallbackDir
                        );
                    errors.write(row, reason);
                    state.skipped += 1;
                };
                const exec = (sql) => session.command(sql);
                // 出错后事务还能继续用，才能逐行重试找出出错的行：PostgreSQL 出错后整个事务作废，
                // 要先退回保存点；Oracle 出错的语句自动撤销，不用保存点。
                const useSavepoint = transactional && dialect !== 'ora';
                let savepointSet = false;
                const guarded = async (sql) => {
                    if (!useSavepoint) return exec(sql);
                    const release = savepointSet
                        ? savepointSql.release(dialect)
                        : null;
                    const steps = [release, savepointSql.set(dialect)].filter(
                        Boolean
                    );
                    savepointSet = true;
                    if (MULTI.has(dialect))
                        return exec(`${steps.join(';\n')};\n${sql}`);
                    for (const step of steps) await exec(step);
                    return exec(sql);
                };
                const backToSavepoint = () =>
                    useSavepoint && savepointSet
                        ? exec(savepointSql.back(dialect))
                        : undefined;
                // 写一段行。整段出错时退回保存点、对半拆开重试，直到找出出错的行（远程库上逐行重试太慢）：
                // 默认模式遇到出错的行就停（随后整体回滚），跳过模式记下继续。
                // 跳过模式下转换出错的行也在段里，出错的行按行号顺序写进文件。
                const write = async (rows) => {
                    if (job.cancelled) throw new Error('导入已取消');
                    const good = rows.filter((r) => !r.error);
                    if (good.length) {
                        try {
                            await guarded(
                                insertSql(
                                    dialect,
                                    target,
                                    mapped,
                                    good.map((r) => r.sql)
                                )
                            );
                        } catch (error) {
                            if (job.cancelled || session.cancelRequested)
                                throw error;
                            await backToSavepoint();
                            if (good.length > 1) {
                                const cut = rows.indexOf(
                                    good[Math.floor(good.length / 2)]
                                );
                                await write(rows.slice(0, cut));
                                await write(rows.slice(cut));
                                return;
                            }
                            const reason = `写入失败：${firstLine(error?.message)}`;
                            if (!skipMode) {
                                throw Object.assign(
                                    new Error(
                                        `第 ${good[0].row.line} 行${reason}`
                                    ),
                                    { importLine: good[0].row.line }
                                );
                            }
                            for (const r of rows) {
                                failRow(r.row, r.error ?? reason);
                            }
                            return;
                        }
                        state.imported += good.length;
                        progress();
                    }
                    for (const r of rows) {
                        if (r.error) failRow(r.row, r.error);
                    }
                };
                const flush = async (rows) => {
                    if (!rows.length) return;
                    await write(rows);
                    progress();
                };

                if (transactional) {
                    await exec(BEGIN[databaseType]);
                    open = true;
                }
                try {
                    let first = true;
                    let pending = [];
                    let chars = 0;
                    const source = readSource(entry, options);
                    try {
                        for await (const batch of source) {
                            for (const row of batch) {
                                if (first) {
                                    first = false;
                                    const width = Math.min(
                                        MAX_COLUMNS,
                                        row.values.length
                                    );
                                    header = headerNames(
                                        row,
                                        width,
                                        options.header
                                    );
                                    mapped = checkMapping(
                                        info.columns,
                                        mapping,
                                        width
                                    );
                                    if (options.header) continue;
                                }
                                state.read += 1;
                                const converted = convertRow(
                                    dialect,
                                    mapped,
                                    row.values,
                                    convertOptions
                                );
                                if (converted.error && !skipMode) {
                                    failRow(row, converted.error);
                                }
                                pending.push(
                                    converted.error
                                        ? { row, error: converted.error }
                                        : { row, sql: converted.sql }
                                );
                                chars += converted.sql?.length ?? 0;
                                if (
                                    pending.length >= maxRows ||
                                    chars >= BATCH_SQL_CHARS
                                ) {
                                    await flush(pending);
                                    pending = [];
                                    chars = 0;
                                }
                            }
                            if (job.cancelled) throw new Error('导入已取消');
                        }
                    } finally {
                        await source.return?.();
                    }
                    if (first || (!state.read && !state.skipped)) {
                        throw new Error('文件里没有数据');
                    }
                    await flush(pending);
                    if (open) {
                        await exec('COMMIT');
                        open = false;
                    }
                } catch (error) {
                    if (open && !session.forcedClose) {
                        await exec('ROLLBACK').catch(() => {});
                        result.rolledBack = true;
                    } else if (open) {
                        result.rolledBack = true;
                    }
                    open = false;
                    throw error;
                }
            }
        );
        progress(true);
    } catch (error) {
        const cancelled = job.cancelled;
        result.status = cancelled ? 'cancelled' : 'failed';
        result.error = cancelled
            ? info?.transactional
                ? '导入已取消，已写入的行全部回滚'
                : '导入已取消；ClickHouse 不能回滚，取消前已写入的批次保留'
            : error.handled || error.importLine
              ? error.message
              : (explainAuthError(error)?.message ?? String(error));
        if (error.importLine) result.line = error.importLine;
        if (info?.transactional) result.rolledBack = true;
        progress(true);
    } finally {
        jobs.delete(key);
        errors?.close();
        await closeTab(owner, job.tabId).catch(() => {});
    }
    const imported =
        info?.transactional && result.status !== 'done' ? 0 : state.imported;
    const out = {
        ...result,
        read: state.read,
        imported,
        skipped: state.skipped,
        transactional: info?.transactional !== false,
        ms: Date.now() - started,
        ...(errors ? { errorFile: path.basename(errors.file) } : {}),
    };
    if (errors) {
        finished.set(key, errors.file);
        if (finished.size > MAX_FILES)
            finished.delete(finished.keys().next().value);
    }
    log?.({
        at: started,
        ms: out.ms,
        ok: out.status === 'done',
        sql: `-- 从 ${path.basename(entry.file)} 导入（${skipMode ? '跳过出错的行' : '出错全部回滚'}）\n${
            mapped && info?.target
                ? insertSql(dialect, info.target, mapped, ['(…)'])
                : ''
        }`,
        rows: imported,
        error: out.status === 'done' ? undefined : out.error,
        file: path.basename(entry.file),
        tx: info?.transactional
            ? { state: out.status === 'done' ? 'committed' : 'rolledBack' }
            : { state: 'auto' },
    });
    return out;
}

/** 取消导入：停下正在执行的语句，事务回滚。 */
async function cancelImport({ owner, jobId }) {
    const job = jobs.get(jobKey(owner, jobId));
    if (!job) return { status: 'idle' };
    job.cancelled = true;
    await cancelTab(owner, job.tabId);
    return { status: 'cancelled' };
}

async function cancelOwnerImports(owner) {
    const prefix = `${owner}/`;
    for (const [token, entry] of [...files.entries()]) {
        if (entry.owner === owner) files.delete(token);
    }
    await Promise.all(
        [...jobs.keys()]
            .filter((key) => key.startsWith(prefix))
            .map((key) =>
                cancelImport({ owner, jobId: key.slice(prefix.length) })
            )
    );
}

/** 跳过的行所在文件的完整路径，供“打开所在文件夹”。 */
const errorFileOf = (owner, jobId) => finished.get(jobKey(owner, jobId));

module.exports = {
    chooseImportFile,
    registerImportFile,
    importTableInfo,
    previewImport,
    runImport,
    cancelImport,
    cancelOwnerImports,
    errorFileOf,
    autoMapping,
    convertRow,
    insertSql,
};
