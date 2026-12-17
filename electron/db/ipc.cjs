// 查询标签的进程间接口。会话按发起请求的窗口区分，窗口只能操作自己的标签；
// 密码不经过窗口，由主进程按连接标识填入。
const path = require('node:path');
const {
    executeQuery,
    fetchMore,
    cancelQuery,
    closeResult,
} = require('./query.cjs');
const { explainQuery } = require('./explain.cjs');
const { closeTab } = require('./sessions.cjs');
const { listChildren, objectDdl } = require('./catalog.cjs');
const exportJobs = require('./export/jobs.cjs');
const { FORMATS } = require('./export/writer.cjs');
const { createAiQuery } = require('./ai-query.cjs');

const TAB_ID = /^[\w.:-]{1,80}$/;
const COLUMN_KINDS = new Set([
    'number',
    'text',
    'bool',
    'time',
    'json',
    'array',
    'binary',
]);
const MAX_EXPORT_COLUMNS = 4096;
const MAX_ROWS_PER_CALL = 20000;

function exportFormat(raw) {
    if (!FORMATS.includes(raw)) throw new Error('不支持的导出格式');
    return raw;
}

function exportJobId(raw) {
    const jobId = String(raw ?? '');
    if (!TAB_ID.test(jobId)) throw new Error('导出任务标识无效');
    return jobId;
}

// 只取认识的选项。
function exportOptions(raw) {
    const options = {};
    if ([',', '\t', ';', '|'].includes(raw?.delimiter)) {
        options.delimiter = raw.delimiter;
    }
    for (const key of ['header', 'bom']) {
        if (typeof raw?.[key] === 'boolean') options[key] = raw[key];
    }
    if (raw?.nullText === '' || raw?.nullText === 'NULL') {
        options.nullText = raw.nullText;
    }
    if (raw?.style === 'array' || raw?.style === 'lines') {
        options.style = raw.style;
    }
    if (typeof raw?.table === 'string' && raw.table.length <= 512) {
        options.table = raw.table;
    }
    const per = Number(raw?.rowsPerInsert);
    if (Number.isInteger(per) && per >= 1 && per <= 10000) {
        options.rowsPerInsert = per;
    }
    if (raw?.overflow === 'split' || raw?.overflow === 'stop') {
        options.overflow = raw.overflow;
    }
    return options;
}

function exportColumns(raw) {
    if (!Array.isArray(raw) || !raw.length || raw.length > MAX_EXPORT_COLUMNS) {
        throw new Error('导出的列无效');
    }
    return raw.map((c) => ({
        name: String(c?.name ?? '').slice(0, NAME_MAX),
        ...(COLUMN_KINDS.has(c?.kind) ? { kind: c.kind } : {}),
    }));
}

function exportRows(raw) {
    if (!Array.isArray(raw) || raw.length > MAX_ROWS_PER_CALL) {
        throw new Error('导出的数据无效');
    }
    if (!raw.every(Array.isArray)) throw new Error('导出的数据无效');
    return raw;
}

// 对象树节点只取认识的字段，名字限制长度，避免把任意内容拼进查询。
const NAME_MAX = 256;
function objectRef(raw) {
    const ref = {};
    for (const key of ['kind', 'database', 'schema', 'name', 'oid']) {
        const value = raw?.[key];
        if (value === undefined || value === null) continue;
        if (typeof value !== 'string' || value.length > NAME_MAX) {
            throw new Error('对象名无效');
        }
        ref[key] = value;
    }
    return ref;
}

function tabOf(event, request) {
    const tabId = String(request?.tabId ?? '');
    if (!TAB_ID.test(tabId)) throw new Error('查询标签标识无效');
    return { owner: event.sender.id, tabId };
}

function registerExportIpc(
    ipcMain,
    guard,
    { withSavedPassword, dialog, shell, app, BrowserWindow }
) {
    let lastDir = null;
    // 端到端测试用：设了这个环境变量时不弹保存对话框，直接存到该目录。
    const testDir = process.env.DBDRAFT_TEST_SAVE_DIR;
    const saveDialog = testDir
        ? {
              showSaveDialog: async (_win, { defaultPath }) => ({
                  canceled: false,
                  filePath: path.join(testDir, path.basename(defaultPath)),
              }),
          }
        : dialog;
    ipcMain.handle('export:choose-file', async (event, request) => {
        guard(event);
        const chosen = await exportJobs.chooseFile({
            owner: event.sender.id,
            dialog: saveDialog,
            win: BrowserWindow.fromWebContents(event.sender),
            defaultDir: lastDir ?? app.getPath('downloads'),
            name: String(request?.name ?? ''),
            format: exportFormat(request?.format),
        });
        if (!chosen) return null;
        lastDir = chosen.dir;
        return { token: chosen.token, name: chosen.name };
    });
    ipcMain.handle('export:query', async (event, request) => {
        guard(event);
        const jobId = exportJobId(request?.jobId);
        const sender = event.sender;
        return exportJobs.exportQuery({
            owner: sender.id,
            jobId,
            token: String(request?.token ?? ''),
            databaseType: request?.databaseType,
            connection: withSavedPassword(request?.connection),
            sql: String(request?.sql ?? ''),
            format: exportFormat(request?.format),
            options: exportOptions(request?.options),
            onProgress: ({ rows }) => {
                if (!sender.isDestroyed()) {
                    sender.send('export:progress', { jobId, rows });
                }
            },
        });
    });
    ipcMain.handle('export:begin-result', async (event, request) => {
        guard(event);
        return exportJobs.beginResultExport({
            owner: event.sender.id,
            jobId: exportJobId(request?.jobId),
            token: String(request?.token ?? ''),
            databaseType: request?.databaseType,
            columns: exportColumns(request?.columns),
            format: exportFormat(request?.format),
            options: exportOptions(request?.options),
        });
    });
    ipcMain.handle('export:write-result', async (event, request) => {
        guard(event);
        return exportJobs.writeResultRows({
            owner: event.sender.id,
            jobId: exportJobId(request?.jobId),
            rows: exportRows(request?.rows),
        });
    });
    ipcMain.handle('export:finish-result', async (event, request) => {
        guard(event);
        return exportJobs.finishResultExport({
            owner: event.sender.id,
            jobId: exportJobId(request?.jobId),
        });
    });
    ipcMain.handle('export:cancel', async (event, request) => {
        guard(event);
        return exportJobs.cancelExport({
            owner: event.sender.id,
            jobId: exportJobId(request?.jobId),
        });
    });
    ipcMain.handle('export:reveal', async (event, request) => {
        guard(event);
        const file = exportJobs.finishedFile(
            event.sender.id,
            exportJobId(request?.jobId)
        );
        if (!file) throw new Error('找不到导出的文件');
        shell.showItemInFolder(file);
        return true;
    });
}

// 界面传来的项目设置只取环境和只读，地址、账号以连接本身为准。
const connectionGuardOf = (raw) => ({
    env: typeof raw?.env === 'string' ? raw.env : undefined,
    readOnly: raw?.readOnly === true,
});

function registerAiQueryIpc(ipcMain, guard, { withSavedPassword, getGrants }) {
    const ai = createAiQuery({ getGrants, withSavedPassword });
    const common = (event, request) => ({
        owner: event.sender.id,
        databaseType: request?.databaseType,
        connection: request?.connection,
        guard: connectionGuardOf(request?.guard),
    });
    ipcMain.handle('ai-query:schema', async (event, request) => {
        guard(event);
        return ai.schema({
            ...common(event, request),
            node: objectRef(request?.node),
        });
    });
    ipcMain.handle('ai-query:check', async (event, request) => {
        guard(event);
        return ai.check({
            ...common(event, request),
            mode: request?.mode === 'write' ? 'write' : 'read',
            sql: String(request?.sql ?? ''),
        });
    });
    ipcMain.handle('ai-query:run', async (event, request) => {
        guard(event);
        return ai.run({
            ...common(event, request),
            cardId: request?.cardId,
            sql: String(request?.sql ?? ''),
        });
    });
    ipcMain.handle('ai-query:write', async (event, request) => {
        guard(event);
        return ai.write({
            ...common(event, request),
            cardId: request?.cardId,
            sql: String(request?.sql ?? ''),
        });
    });
    ipcMain.handle('ai-query:explain', async (event, request) => {
        guard(event);
        return ai.explain({
            ...common(event, request),
            sql: String(request?.sql ?? ''),
        });
    });
    ipcMain.handle('ai-query:cancel', async (event, request) => {
        guard(event);
        return {
            status: await ai.cancel({
                owner: event.sender.id,
                cardId: request?.cardId,
            }),
        };
    });
}

function registerQueryIpc(ipcMain, guard, deps) {
    const { withSavedPassword } = deps;
    registerExportIpc(ipcMain, guard, deps);
    registerAiQueryIpc(ipcMain, guard, deps);
    ipcMain.handle('query:execute', async (event, request) => {
        guard(event);
        return executeQuery({
            ...tabOf(event, request),
            databaseType: request?.databaseType,
            connection: withSavedPassword(request?.connection),
            sql: String(request?.sql ?? ''),
        });
    });
    ipcMain.handle('query:explain', async (event, request) => {
        guard(event);
        return explainQuery({
            ...tabOf(event, request),
            databaseType: request?.databaseType,
            connection: withSavedPassword(request?.connection),
            sql: String(request?.sql ?? ''),
            analyze: request?.analyze === true,
        });
    });
    ipcMain.handle('query:fetch-more', async (event, request) => {
        guard(event);
        return fetchMore({
            ...tabOf(event, request),
            queryId: request?.queryId,
        });
    });
    ipcMain.handle('query:cancel', async (event, request) => {
        guard(event);
        return cancelQuery(tabOf(event, request));
    });
    ipcMain.handle('query:close-result', async (event, request) => {
        guard(event);
        return closeResult({
            ...tabOf(event, request),
            queryId: request?.queryId,
        });
    });
    ipcMain.handle('query:close-tab', async (event, request) => {
        guard(event);
        const { owner, tabId } = tabOf(event, request);
        await closeTab(owner, tabId);
    });
    ipcMain.handle('catalog:children', async (event, request) => {
        guard(event);
        return listChildren({
            owner: event.sender.id,
            databaseType: request?.databaseType,
            connection: withSavedPassword(request?.connection),
            node: objectRef(request?.node),
        });
    });
    ipcMain.handle('catalog:ddl', async (event, request) => {
        guard(event);
        return objectDdl({
            owner: event.sender.id,
            databaseType: request?.databaseType,
            connection: withSavedPassword(request?.connection),
            item: objectRef(request?.item),
        });
    });
}

module.exports = { registerQueryIpc };
