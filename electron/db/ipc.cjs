// 查询标签的进程间接口。会话按发起请求的窗口区分，窗口只能操作自己的标签；
// 密码不经过窗口，由主进程按连接标识填入。
const {
    executeQuery,
    fetchMore,
    cancelQuery,
    closeResult,
} = require('./query.cjs');
const { closeTab } = require('./sessions.cjs');

const TAB_ID = /^[\w.:-]{1,80}$/;

function tabOf(event, request) {
    const tabId = String(request?.tabId ?? '');
    if (!TAB_ID.test(tabId)) throw new Error('查询标签标识无效');
    return { owner: event.sender.id, tabId };
}

function registerQueryIpc(ipcMain, guard, { withSavedPassword }) {
    ipcMain.handle('query:execute', async (event, request) => {
        guard(event);
        return executeQuery({
            ...tabOf(event, request),
            databaseType: request?.databaseType,
            connection: withSavedPassword(request?.connection),
            sql: String(request?.sql ?? ''),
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
}

module.exports = { registerQueryIpc };
