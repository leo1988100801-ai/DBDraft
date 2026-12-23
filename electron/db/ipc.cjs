// 查询标签的进程间接口。会话按发起请求的窗口区分，窗口只能操作自己的标签；
// 密码不经过窗口，由主进程按连接标识填入。
const path = require('node:path');
const {
    executeQuery,
    fetchMore,
    cancelQuery,
    closeResult,
    endTransaction,
    implicitCommitCheck,
} = require('./query.cjs');
const { explainQuery } = require('./explain.cjs');
const { closeTab, onTransactionNotice } = require('./sessions.cjs');
const { listChildren, objectDdl } = require('./catalog.cjs');
const exportJobs = require('./export/jobs.cjs');
const { FORMATS } = require('./export/writer.cjs');
const { createAiQuery } = require('./ai-query.cjs');
const { planWrite } = require('./write-plan.cjs');
const {
    estimateWrite,
    executeWrite,
    cancelWrite,
} = require('./write-exec.cjs');
const {
    tableEditInfo,
    previewTableEdit,
    executeTableEdit,
} = require('./table-edit.cjs');
const { appendLog, logContext } = require('../exec-log.cjs');
const { forgetHost, setHostKeyConfirmer } = require('./ssh-tunnel.cjs');
const importJobs = require('./import/run.cjs');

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
        const sql = String(request?.sql ?? '');
        const started = Date.now();
        const record = (fields) =>
            appendLog({
                ...logContext(request?.log, request?.connection),
                source: 'user',
                action: 'export',
                databaseType: request?.databaseType,
                at: started,
                sql,
                ms: Date.now() - started,
                ...fields,
            });
        try {
            const result = await exportJobs.exportQuery({
                owner: sender.id,
                jobId,
                token: String(request?.token ?? ''),
                databaseType: request?.databaseType,
                connection: withSavedPassword(request?.connection),
                sql,
                format: exportFormat(request?.format),
                options: exportOptions(request?.options),
                onProgress: ({ rows }) => {
                    if (!sender.isDestroyed()) {
                        sender.send('export:progress', { jobId, rows });
                    }
                },
            });
            record({ ms: result.ms, returned: result.rows, file: result.file });
            return result;
        } catch (error) {
            record({ ok: false, error: error?.message ?? String(error) });
            throw error;
        }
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

// 执行写入前用户的确认：生产连接输入的连接名、是否勾选了危险语句。
const confirmOf = (raw) => ({
    name: typeof raw?.name === 'string' ? raw.name.slice(0, NAME_MAX) : '',
    dangers: raw?.dangers === true,
});

const writeStatementsOf = (request) =>
    Array.isArray(request?.statements)
        ? { statements: request.statements.map((s) => String(s ?? '')) }
        : { sql: String(request?.sql ?? '') };

const importTableOf = (raw) => {
    const pick = (v) =>
        typeof v === 'string' && v ? v.slice(0, NAME_MAX) : undefined;
    return {
        database: pick(raw?.database),
        schema: pick(raw?.schema),
        name: pick(raw?.name) ?? '',
    };
};

const importMappingOf = (raw) =>
    Array.isArray(raw)
        ? raw.slice(0, 1000).map((m) => ({
              column: String(m?.column ?? '').slice(0, NAME_MAX),
              source:
                  m?.source === null || m?.source === undefined
                      ? null
                      : Number(m.source),
          }))
        : [];

function registerImportIpc(
    ipcMain,
    guard,
    { withSavedPassword, dialog, shell, app, BrowserWindow }
) {
    let lastDir = null;
    const jobIdOf = (raw) => {
        const id = String(raw ?? '');
        if (!TAB_ID.test(id)) throw new Error('导入任务标识无效');
        return id;
    };
    ipcMain.handle('import:choose-file', async (event) => {
        guard(event);
        const chosen = await importJobs.chooseImportFile({
            owner: event.sender.id,
            dialog,
            win: BrowserWindow.fromWebContents(event.sender),
            defaultDir: lastDir ?? app.getPath('downloads'),
        });
        if (!chosen) return null;
        lastDir = chosen.dir;
        return {
            token: chosen.token,
            name: chosen.name,
            format: chosen.format,
            size: chosen.size,
        };
    });
    ipcMain.handle('import:table-info', async (event, request) => {
        guard(event);
        return importJobs.importTableInfo({
            owner: event.sender.id,
            databaseType: request?.databaseType,
            connection: withSavedPassword(request?.connection),
            table: importTableOf(request?.table),
        });
    });
    ipcMain.handle('import:preview', async (event, request) => {
        guard(event);
        const columns = Array.isArray(request?.columns)
            ? request.columns.slice(0, 1000).map((c) => ({
                  name: String(c?.name ?? ''),
                  type: String(c?.type ?? ''),
                  notNull: c?.notNull === true,
                  kind: typeof c?.kind === 'string' ? c.kind : undefined,
                  ...(c?.readOnly ? { readOnly: String(c.readOnly) } : {}),
              }))
            : undefined;
        return importJobs.previewImport({
            owner: event.sender.id,
            token: request?.token,
            options: request?.options,
            databaseType: request?.databaseType,
            info: columns ? { columns } : undefined,
            mapping: request?.mapping
                ? importMappingOf(request.mapping)
                : undefined,
        });
    });
    ipcMain.handle('import:run', async (event, request) => {
        guard(event);
        const sender = event.sender;
        const jobId = jobIdOf(request?.jobId);
        return importJobs.runImport({
            owner: sender.id,
            jobId,
            token: request?.token,
            databaseType: request?.databaseType,
            connection: withSavedPassword(request?.connection),
            guard: {
                ...connectionGuardOf(request?.guard),
                name:
                    typeof request?.guard?.name === 'string'
                        ? request.guard.name
                        : '',
            },
            confirm: confirmOf(request?.confirm),
            table: importTableOf(request?.table),
            options: request?.options,
            mapping: importMappingOf(request?.mapping),
            mode: request?.mode === 'skip' ? 'skip' : 'all',
            fallbackDir: app.getPath('downloads'),
            onProgress: (progress) => {
                if (!sender.isDestroyed()) {
                    sender.send('import:progress', { jobId, ...progress });
                }
            },
            log: (fields) =>
                appendLog({
                    ...logContext(request?.log, request?.connection),
                    source: 'user',
                    action: 'import',
                    databaseType: request?.databaseType,
                    ...fields,
                }),
        });
    });
    ipcMain.handle('import:cancel', async (event, request) => {
        guard(event);
        return importJobs.cancelImport({
            owner: event.sender.id,
            jobId: jobIdOf(request?.jobId),
        });
    });
    ipcMain.handle('import:reveal', async (event, request) => {
        guard(event);
        const file = importJobs.errorFileOf(
            event.sender.id,
            jobIdOf(request?.jobId)
        );
        if (!file) throw new Error('找不到出错的行所在的文件');
        shell.showItemInFolder(file);
        return true;
    });
}

function registerWriteIpc(ipcMain, guard, { withSavedPassword }) {
    const requestTab = (request) => {
        const id = String(request?.requestId ?? '');
        if (!TAB_ID.test(id)) throw new Error('请求标识无效');
        return `write-${id}`;
    };
    // 不连接数据库：分组、危险语句、是否有写语句。
    ipcMain.handle('db:write-plan', async (event, request) => {
        guard(event);
        return planWrite({
            databaseType: request?.databaseType,
            forbidDrop: request?.forbidDrop === true,
            ...writeStatementsOf(request),
        });
    });
    ipcMain.handle('db:write-estimate', async (event, request) => {
        guard(event);
        const plan = planWrite({
            databaseType: request?.databaseType,
            ...writeStatementsOf(request),
        });
        return estimateWrite({
            owner: event.sender.id,
            databaseType: request?.databaseType,
            connection: withSavedPassword(request?.connection),
            plan,
        });
    });
    ipcMain.handle('db:write-execute', async (event, request) => {
        guard(event);
        return executeWrite({
            owner: event.sender.id,
            tabId: requestTab(request),
            databaseType: request?.databaseType,
            connection: withSavedPassword(request?.connection),
            guard: {
                ...connectionGuardOf(request?.guard),
                name:
                    typeof request?.guard?.name === 'string'
                        ? request.guard.name
                        : '',
            },
            confirm: confirmOf(request?.confirm),
            forbidDrop: request?.forbidDrop === true,
            ...writeStatementsOf(request),
            log: {
                ...logContext(request?.log, request?.connection),
                source: 'user',
                action: 'sync',
            },
        });
    });
    const tableOf = (raw) => {
        const pick = (v) =>
            typeof v === 'string' && v ? v.slice(0, NAME_MAX) : undefined;
        return {
            database: pick(raw?.database),
            schema: pick(raw?.schema),
            name: pick(raw?.name) ?? '',
        };
    };
    ipcMain.handle('db:table-edit-info', async (event, request) => {
        guard(event);
        return tableEditInfo({
            owner: event.sender.id,
            databaseType: request?.databaseType,
            connection: withSavedPassword(request?.connection),
            table: tableOf(request?.table),
        });
    });
    ipcMain.handle('db:table-edit-preview', async (event, request) => {
        guard(event);
        return previewTableEdit({
            owner: event.sender.id,
            databaseType: request?.databaseType,
            connection: withSavedPassword(request?.connection),
            table: tableOf(request?.table),
            changes: request?.changes,
        });
    });
    ipcMain.handle('db:table-edit-execute', async (event, request) => {
        guard(event);
        return executeTableEdit({
            owner: event.sender.id,
            tabId: requestTab(request),
            databaseType: request?.databaseType,
            connection: withSavedPassword(request?.connection),
            guard: {
                ...connectionGuardOf(request?.guard),
                name:
                    typeof request?.guard?.name === 'string'
                        ? request.guard.name
                        : '',
            },
            confirm: confirmOf(request?.confirm),
            table: tableOf(request?.table),
            changes: request?.changes,
            log: {
                ...logContext(request?.log, request?.connection),
                source: 'user',
            },
        });
    });
    ipcMain.handle('db:write-cancel', async (event, request) => {
        guard(event);
        return {
            status: await cancelWrite(event.sender.id, requestTab(request)),
        };
    });
}

function registerAiQueryIpc(ipcMain, guard, { withSavedPassword, getGrants }) {
    const ai = createAiQuery({ getGrants, withSavedPassword });
    const common = (event, request) => ({
        owner: event.sender.id,
        databaseType: request?.databaseType,
        connection: request?.connection,
        guard: connectionGuardOf(request?.guard),
        log: { ...logContext(request?.log, request?.connection), source: 'ai' },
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
    ipcMain.handle('ai-query:plan', async (event, request) => {
        guard(event);
        return ai.plan({
            ...common(event, request),
            sql: String(request?.sql ?? ''),
        });
    });
    ipcMain.handle('ai-query:write', async (event, request) => {
        guard(event);
        return ai.write({
            ...common(event, request),
            cardId: request?.cardId,
            sql: String(request?.sql ?? ''),
            confirm: confirmOf(request?.confirm),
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

const HOST_KEY_ANSWER_MS = 5 * 60 * 1000;

// 跳板机：选私钥文件、忘记记住的指纹；第一次连接时在发起请求的窗口里确认指纹。
function registerSshIpc(ipcMain, guard, deps) {
    ipcMain.handle('ssh:choose-key-file', async (event) => {
        guard(event);
        const result = await deps.dialog.showOpenDialog(
            deps.BrowserWindow.fromWebContents(event.sender),
            {
                title: '选择 SSH 私钥文件',
                defaultPath: path.join(deps.app.getPath('home'), '.ssh'),
                properties: ['openFile', 'showHiddenFiles'],
            }
        );
        return result.canceled ? null : (result.filePaths[0] ?? null);
    });
    ipcMain.handle('ssh:forget-host', (event, host, port) => {
        guard(event);
        return forgetHost(String(host ?? ''), port);
    });
    const waiting = new Map();
    let nextId = 1;
    ipcMain.on('ssh:host-key-answer', (event, id, trust) => {
        const pending = waiting.get(id);
        if (!pending || pending.sender !== event.sender.id) return;
        waiting.delete(id);
        pending.resolve(trust === true);
    });
    setHostKeyConfirmer(({ owner, ...request }) => {
        const contents = Number.isInteger(owner)
            ? require('electron').webContents.fromId(owner)
            : undefined;
        if (!contents || contents.isDestroyed()) return false;
        const id = nextId++;
        return new Promise((resolve) => {
            const done = (trust) => {
                clearTimeout(timer);
                contents.removeListener('destroyed', onGone);
                waiting.delete(id);
                resolve(trust);
            };
            const onGone = () => done(false);
            const timer = setTimeout(() => done(false), HOST_KEY_ANSWER_MS);
            contents.once('destroyed', onGone);
            waiting.set(id, { sender: contents.id, resolve: done });
            contents.send('ssh:confirm-host-key', { id, ...request });
        });
    });
}

function registerQueryIpc(ipcMain, guard, deps) {
    const { withSavedPassword } = deps;
    ipcMain.handle('db:choose-sqlite-file', async (event) => {
        guard(event);
        const result = await deps.dialog.showOpenDialog(
            deps.BrowserWindow.fromWebContents(event.sender),
            {
                title: '选择 SQLite 数据库文件',
                filters: [
                    {
                        name: 'SQLite 数据库',
                        extensions: ['db', 'sqlite', 'sqlite3', 'db3'],
                    },
                    { name: '所有文件', extensions: ['*'] },
                ],
                properties: ['openFile'],
            }
        );
        return result.canceled ? null : (result.filePaths[0] ?? null);
    });
    registerSshIpc(ipcMain, guard, deps);
    registerExportIpc(ipcMain, guard, deps);
    registerImportIpc(ipcMain, guard, deps);
    registerAiQueryIpc(ipcMain, guard, deps);
    registerWriteIpc(ipcMain, guard, deps);
    ipcMain.handle('query:execute', async (event, request) => {
        guard(event);
        return executeQuery({
            ...tabOf(event, request),
            databaseType: request?.databaseType,
            connection: withSavedPassword(request?.connection),
            sql: String(request?.sql ?? ''),
            manualCommit: request?.manualCommit === true,
            log: {
                ...logContext(request?.log, request?.connection),
                source: 'user',
            },
        });
    });
    for (const action of ['commit', 'rollback']) {
        ipcMain.handle(`query:${action}`, async (event, request) => {
            guard(event);
            return endTransaction({ ...tabOf(event, request), action });
        });
    }
    ipcMain.handle('query:implicit-commit', async (event, request) => {
        guard(event);
        return implicitCommitCheck({
            ...tabOf(event, request),
            databaseType: request?.databaseType,
            sql: request?.sql,
        });
    });
    onTransactionNotice(({ owner, tabId, kind }) => {
        const win = deps.BrowserWindow?.getAllWindows().find(
            (w) => String(w.webContents.id) === String(owner)
        );
        if (win && !win.webContents.isDestroyed()) {
            win.webContents.send('query:transaction-notice', { tabId, kind });
        }
    });
    ipcMain.handle('query:explain', async (event, request) => {
        guard(event);
        return explainQuery({
            ...tabOf(event, request),
            databaseType: request?.databaseType,
            connection: withSavedPassword(request?.connection),
            sql: String(request?.sql ?? ''),
            analyze: request?.analyze === true,
            log: {
                ...logContext(request?.log, request?.connection),
                source: 'user',
            },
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
