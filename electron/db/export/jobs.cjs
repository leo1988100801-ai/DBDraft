// 导出任务。两种方式：
// - 整条查询：在单独的只读会话里重新执行这条语句，用游标读出全部行写进文件，不受网格的行数上限限制；
//   和标签的会话分开，标签里的结果和事务不受影响，也不会把写语句再执行一遍。
// - 当前结果：界面把已读取的行分批交过来写进文件。
// 文件位置只能由主进程弹出的保存对话框选择，界面拿到的是一次性的凭据，传不了任意路径。
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { runInTab, cancelTab, closeTab } = require('../sessions.cjs');
const { splitStatements } = require('../sql-split.cjs');
const { assertReadOnly } = require('../readonly.cjs');
const { createExportWriter } = require('./writer.cjs');
const { explainAuthError } = require('../connection.cjs');

const QUERY_BATCH_ROWS = 10000;
const PROGRESS_MS = 300;
const MAX_REVEAL = 20;

const EXTENSIONS = {
    csv: 'csv',
    xlsx: 'xlsx',
    json: 'json',
    markdown: 'md',
    sql: 'sql',
};
const FILTER_NAMES = {
    csv: 'CSV',
    xlsx: 'Excel 工作簿',
    json: 'JSON',
    markdown: 'Markdown',
    sql: 'SQL 脚本',
};

const pendingFiles = new Map();
const jobs = new Map();
const finished = new Map();

const jobKey = (owner, jobId) => `${owner}/${jobId}`;
const sessionTab = (jobId) => `export-${jobId}`;

// 文件名里不能用的字符换成下划线。
const safeName = (name) =>
    String(name || '导出')
        // eslint-disable-next-line no-control-regex
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
        .trim()
        .slice(0, 120) || '导出';

/** 弹出保存对话框，返回一次性的凭据和文件名；取消时返回 null。 */
async function chooseFile({ owner, dialog, win, defaultDir, name, format }) {
    const ext = EXTENSIONS[format];
    if (!ext) throw new Error(`不支持的导出格式：${format}`);
    const result = await dialog.showSaveDialog(win, {
        title: '导出到文件',
        defaultPath: path.join(defaultDir, `${safeName(name)}.${ext}`),
        filters: [{ name: FILTER_NAMES[format], extensions: [ext] }],
    });
    if (result.canceled || !result.filePath) return null;
    const token = randomUUID();
    pendingFiles.set(token, { owner, file: result.filePath, format });
    return {
        token,
        name: path.basename(result.filePath),
        dir: path.dirname(result.filePath),
    };
}

function takeFile(owner, token, format) {
    const entry = pendingFiles.get(token);
    pendingFiles.delete(token);
    if (!entry || entry.owner !== owner) throw new Error('请重新选择保存位置');
    if (entry.format !== format)
        throw new Error('导出格式和保存的文件类型不一致');
    return entry.file;
}

function register(owner, jobId, job) {
    const key = jobKey(owner, jobId);
    if (jobs.has(key)) throw new Error('导出任务已存在');
    jobs.set(key, job);
    return key;
}

function remember(owner, jobId, file) {
    const key = jobKey(owner, jobId);
    finished.set(key, file);
    if (finished.size > MAX_REVEAL) {
        finished.delete(finished.keys().next().value);
    }
}

function throttle(fn) {
    let last = 0;
    return (value, force) => {
        const now = Date.now();
        if (force || now - last >= PROGRESS_MS) {
            last = now;
            fn(value);
        }
    };
}

/**
 * 整条查询导出。sql 只能是一条查询语句，总是按只读执行。
 * onProgress({ rows }) 按时间间隔调用。
 */
async function exportQuery({
    owner,
    jobId,
    token,
    databaseType,
    connection,
    sql,
    format,
    options,
    onProgress = () => {},
}) {
    return streamQueryToFile({
        owner,
        jobId,
        file: takeFile(owner, token, format),
        databaseType,
        connection,
        sql,
        format,
        options,
        onProgress,
    });
}

/** 整条查询写进指定文件（命令行直接给路径，界面经保存对话框）；只读执行，读完全部行。 */
async function streamQueryToFile({
    owner,
    jobId,
    file,
    databaseType,
    connection,
    sql,
    format,
    options,
    onProgress = () => {},
}) {
    const statements = splitStatements(sql, databaseType);
    if (statements.length !== 1) {
        throw new Error('整条查询导出一次只能导出一条语句');
    }
    const readOnly = { ...connection, readOnly: true };
    assertReadOnly(statements, databaseType);
    const job = { cancelled: false, writer: null, mode: 'query' };
    const key = register(owner, jobId, job);
    const started = Date.now();
    const progress = throttle(onProgress);
    const tab = {
        owner,
        tabId: sessionTab(jobId),
        databaseType,
        connection: readOnly,
    };
    try {
        const summary = await runInTab(tab, async (session) => {
            const cursor = await session.openCursor(statements[0], {
                queryId: `${jobId}-0`,
            });
            try {
                let rows = 0;
                for (;;) {
                    if (job.cancelled) throw new Error('导出已取消');
                    const batch = await cursor.read(QUERY_BATCH_ROWS);
                    if (!job.writer) {
                        if (!cursor.columns.length) {
                            throw new Error('这条语句没有返回结果，不能导出');
                        }
                        job.writer = await createExportWriter({
                            file,
                            format,
                            columns: cursor.columns,
                            databaseType,
                            options,
                        });
                    }
                    rows += await job.writer.write(batch.rows);
                    progress({ rows });
                    if (batch.done || job.writer.full) break;
                }
                progress({ rows }, true);
                return await job.writer.finish();
            } finally {
                await cursor.close().catch(() => {});
            }
        });
        remember(owner, jobId, file);
        return {
            ...summary,
            file: path.basename(file),
            ms: Date.now() - started,
        };
    } catch (error) {
        await job.writer?.abort();
        if (job.cancelled) throw new Error('导出已取消');
        throw explainAuthError(error);
    } finally {
        jobs.delete(key);
        await closeTab(owner, tab.tabId).catch(() => {});
    }
}

/** 当前结果导出：先打开，界面分批写入，最后完成。 */
async function beginResultExport({
    owner,
    jobId,
    token,
    databaseType,
    columns,
    format,
    options,
}) {
    const file = takeFile(owner, token, format);
    const writer = await createExportWriter({
        file,
        format,
        columns,
        databaseType,
        options,
    });
    register(owner, jobId, {
        cancelled: false,
        writer,
        mode: 'result',
        file,
        started: Date.now(),
    });
}

function resultJob(owner, jobId) {
    const job = jobs.get(jobKey(owner, jobId));
    if (!job || job.mode !== 'result') throw new Error('导出任务已结束');
    if (job.cancelled) throw new Error('导出已取消');
    return job;
}

async function writeResultRows({ owner, jobId, rows }) {
    const job = resultJob(owner, jobId);
    try {
        const written = await job.writer.write(rows);
        return { written, full: job.writer.full };
    } catch (error) {
        await abortJob(owner, jobId);
        throw error;
    }
}

async function finishResultExport({ owner, jobId }) {
    const job = resultJob(owner, jobId);
    const key = jobKey(owner, jobId);
    try {
        const summary = await job.writer.finish();
        remember(owner, jobId, job.file);
        return {
            ...summary,
            file: path.basename(job.file),
            ms: Date.now() - job.started,
        };
    } catch (error) {
        await job.writer.abort();
        throw error;
    } finally {
        jobs.delete(key);
    }
}

async function abortJob(owner, jobId) {
    const key = jobKey(owner, jobId);
    const job = jobs.get(key);
    if (!job) return;
    job.cancelled = true;
    if (job.mode === 'result') {
        jobs.delete(key);
        await job.writer.abort();
    }
}

/** 取消导出：整条查询时先停下数据库里的语句，删掉没写完的文件。 */
async function cancelExport({ owner, jobId }) {
    const job = jobs.get(jobKey(owner, jobId));
    if (!job) return { status: 'idle' };
    await abortJob(owner, jobId);
    if (job.mode === 'query') await cancelTab(owner, sessionTab(jobId));
    return { status: 'cancelled' };
}

/** 窗口关闭或重新加载时取消它的全部导出。 */
async function cancelOwnerExports(owner) {
    const prefix = `${owner}/`;
    for (const key of [...pendingFiles.keys()]) {
        if (pendingFiles.get(key).owner === owner) pendingFiles.delete(key);
    }
    await Promise.all(
        [...jobs.keys()]
            .filter((key) => key.startsWith(prefix))
            .map((key) =>
                cancelExport({ owner, jobId: key.slice(prefix.length) })
            )
    );
}

/** 已完成的导出文件的完整路径，供“打开所在文件夹”。 */
const finishedFile = (owner, jobId) => finished.get(jobKey(owner, jobId));

module.exports = {
    chooseFile,
    exportQuery,
    streamQueryToFile,
    beginResultExport,
    writeResultRows,
    finishResultExport,
    cancelExport,
    cancelOwnerExports,
    finishedFile,
    safeName,
    QUERY_BATCH_ROWS,
};
