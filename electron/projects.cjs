const { app, dialog, shell, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const PROJECT_EXT = 'dbm';
/** Project files created before the rename still open. */
const LEGACY_PROJECT_EXTS = ['biaomo', 'chartdb'];
const PROJECT_EXTS = [PROJECT_EXT, ...LEGACY_PROJECT_EXTS];
const MAX_RECENT = 20;
const saveFilters = [
    { name: 'DBDraft 项目', extensions: [PROJECT_EXT] },
    { name: '所有文件', extensions: ['*'] },
];
const openFilters = [
    { name: 'DBDraft 项目', extensions: PROJECT_EXTS },
    { name: '所有文件', extensions: ['*'] },
];
const isProjectFile = (filePath) =>
    PROJECT_EXTS.includes(path.extname(filePath).slice(1).toLowerCase());

const recentFile = () =>
    path.join(app.getPath('userData'), 'recent-projects.json');

function readRecent() {
    try {
        const list = JSON.parse(fs.readFileSync(recentFile(), 'utf8'));
        return Array.isArray(list) ? list.filter((r) => r && r.path) : [];
    } catch {
        return [];
    }
}

function writeRecent(list) {
    fs.mkdirSync(path.dirname(recentFile()), { recursive: true });
    fs.writeFileSync(
        recentFile(),
        JSON.stringify(list.slice(0, MAX_RECENT), null, 2)
    );
}

const samePath = (a, b) =>
    path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

function touchRecent(filePath, info = {}) {
    const rest = readRecent().filter((r) => !samePath(r.path, filePath));
    writeRecent([
        {
            path: path.resolve(filePath),
            ...info,
            openedAt: new Date().toISOString(),
        },
        ...rest,
    ]);
}

function assertProjectPath(filePath) {
    if (typeof filePath !== 'string' || !filePath.trim()) {
        throw new Error('无效的项目路径');
    }
    return path.resolve(filePath);
}

function ensureExt(filePath) {
    return isProjectFile(filePath) ? filePath : `${filePath}.${PROJECT_EXT}`;
}

/** Write to a temp file first so a crash never leaves a half-written project. */
function writeAtomic(filePath, content) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, content, 'utf8');
    try {
        fs.renameSync(tmp, filePath);
    } catch (error) {
        // Windows refuses to rename over a file another process holds open.
        fs.copyFileSync(tmp, filePath);
        fs.rmSync(tmp, { force: true });
        if (!fs.existsSync(filePath)) throw error;
    }
}

function projectSummary(content) {
    try {
        const data = JSON.parse(content);
        return {
            name: data.name,
            databaseType: data.diagram?.databaseType,
            tableCount: Array.isArray(data.diagram?.tables)
                ? data.diagram.tables.length
                : undefined,
        };
    } catch {
        return {};
    }
}

function findProjectArg(argv) {
    return argv
        .slice(1)
        .find(
            (arg) =>
                !arg.startsWith('-') && isProjectFile(arg) && fs.existsSync(arg)
        );
}

let pendingOpenPath = findProjectArg(process.argv);

/** Project file each window last read or wrote, keyed by webContents id. */
const projectByWindow = new Map();

const projectPathFor = (webContents) =>
    projectByWindow.get(webContents.id) ?? null;

// 界面当前打开的项目记在本机文件里，命令行改写项目前据此判断，避免被界面的自动保存覆盖。
const openByWindow = new Map();
const openRegistryFile = () =>
    path.join(app.getPath('userData'), 'open-projects.json');

function syncOpenRegistry() {
    try {
        fs.mkdirSync(path.dirname(openRegistryFile()), { recursive: true });
        fs.writeFileSync(
            openRegistryFile(),
            JSON.stringify({
                pid: process.pid,
                paths: [...new Set(openByWindow.values())],
            })
        );
    } catch {
        // 写不了时命令行只是少一道检查。
    }
}

function markOpen(webContents, filePath) {
    if (!openByWindow.has(webContents.id)) {
        const id = webContents.id;
        webContents.once('destroyed', () => {
            openByWindow.delete(id);
            syncOpenRegistry();
        });
    }
    openByWindow.set(webContents.id, filePath);
    syncOpenRegistry();
}

const pidAlive = (pid) => {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error?.code === 'EPERM';
    }
};

/** 命令行用：这个项目是否正在另一个 DBDraft 界面里打开。 */
function isOpenInGui(filePath) {
    try {
        const data = JSON.parse(fs.readFileSync(openRegistryFile(), 'utf8'));
        if (!Number.isInteger(data?.pid) || data.pid === process.pid) {
            return false;
        }
        if (!pidAlive(data.pid)) return false;
        return (Array.isArray(data.paths) ? data.paths : []).some(
            (p) => typeof p === 'string' && samePath(p, filePath)
        );
    } catch {
        return false;
    }
}

/** Called for a second launch (e.g. double-clicking a project file). */
function handleSecondInstance(argv, win) {
    const filePath = findProjectArg(argv);
    if (!filePath || !win) return;
    pendingOpenPath = filePath;
    win.webContents.send('project:open-request', path.resolve(filePath));
}

/** macOS "open-file" event; `win` is missing while the app is starting. */
function handleOpenFile(filePath, win) {
    if (!isProjectFile(filePath) || !fs.existsSync(filePath)) return;
    pendingOpenPath = filePath;
    if (win && !win.webContents.isLoading()) {
        win.webContents.send('project:open-request', path.resolve(filePath));
    }
}

function registerProjectIpc(ipcMain, guard) {
    const handle = (channel, fn) =>
        ipcMain.handle(channel, (event, ...args) => {
            guard(event);
            return fn(event, ...args);
        });

    handle('project:choose-new-path', async (event, suggestedName) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        const name = String(suggestedName || '未命名项目').replace(
            /[\\/:*?"<>|]/g,
            '_'
        );
        const result = await dialog.showSaveDialog(win, {
            title: '选择项目保存位置',
            defaultPath: path.join(
                app.getPath('documents'),
                `${name}.${PROJECT_EXT}`
            ),
            filters: saveFilters,
            properties: ['createDirectory', 'showOverwriteConfirmation'],
        });
        return result.canceled || !result.filePath
            ? null
            : ensureExt(result.filePath);
    });

    handle('project:choose-open', async (event) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        const result = await dialog.showOpenDialog(win, {
            title: '打开项目',
            filters: openFilters,
            properties: ['openFile'],
        });
        return result.canceled ? null : (result.filePaths[0] ?? null);
    });

    handle('project:read', (event, filePath) => {
        const target = assertProjectPath(filePath);
        const content = fs.readFileSync(target, 'utf8');
        touchRecent(target, projectSummary(content));
        if (isProjectFile(target)) projectByWindow.set(event.sender.id, target);
        return content;
    });

    handle('project:opened', (event, filePath) => {
        markOpen(event.sender, assertProjectPath(filePath));
        return true;
    });

    // 只在记录的还是这个文件时才移除，避免和随后打开的项目搞混。
    handle('project:closed', (event, filePath) => {
        const current = openByWindow.get(event.sender.id);
        if (
            current &&
            typeof filePath === 'string' &&
            samePath(current, filePath)
        ) {
            openByWindow.delete(event.sender.id);
            syncOpenRegistry();
        }
        return true;
    });

    handle('project:write', (event, filePath, content) => {
        const target = assertProjectPath(filePath);
        if (typeof content !== 'string') throw new Error('无效的项目内容');
        writeAtomic(target, content);
        touchRecent(target, projectSummary(content));
        if (isProjectFile(target)) projectByWindow.set(event.sender.id, target);
        return { path: target, savedAt: new Date().toISOString() };
    });

    handle('project:recent', () =>
        readRecent().map((r) => ({ ...r, exists: fs.existsSync(r.path) }))
    );

    handle('project:recent-remove', (_event, filePath) => {
        writeRecent(
            readRecent().filter((r) => !samePath(r.path, String(filePath)))
        );
        return true;
    });

    handle('project:reveal', (_event, filePath) => {
        shell.showItemInFolder(assertProjectPath(filePath));
        return true;
    });

    handle('project:take-pending-open', () => {
        const filePath = pendingOpenPath ? path.resolve(pendingOpenPath) : null;
        pendingOpenPath = undefined;
        return filePath;
    });
}

/**
 * Gives the renderer a chance to flush a pending autosave before the window
 * goes away; closes anyway after a short timeout. When query tabs still have
 * uncommitted changes the renderer is asked first and may cancel the close.
 */
function installCloseFlush(win, ipcMain, { pendingTransactions } = {}) {
    let allowClose = false;
    let confirming = false;
    win.on('close', (event) => {
        const contents = win.webContents;
        if (allowClose || contents.isDestroyed() || contents.isCrashed()) {
            return;
        }
        event.preventDefault();
        if (confirming) return;
        const pending = pendingTransactions?.() ?? [];
        if (!pending.length) {
            flushThenClose();
            return;
        }
        confirming = true;
        const onResolved = (e, proceed) => {
            if (e.sender !== win.webContents) return;
            ipcMain.removeListener('app:transactions-resolved', onResolved);
            confirming = false;
            if (proceed && !win.isDestroyed()) flushThenClose();
        };
        ipcMain.on('app:transactions-resolved', onResolved);
        win.webContents.send('app:confirm-transactions', pending);
    });
    function flushThenClose() {
        const finish = () => {
            if (allowClose) return;
            allowClose = true;
            ipcMain.removeListener('app:flushed', onFlushed);
            clearTimeout(timer);
            if (!win.isDestroyed()) win.close();
        };
        const onFlushed = (e) => {
            if (e.sender === win.webContents) finish();
        };
        const timer = setTimeout(finish, 3000);
        ipcMain.on('app:flushed', onFlushed);
        win.webContents.send('app:flush');
    }
}

module.exports = {
    registerProjectIpc,
    handleSecondInstance,
    handleOpenFile,
    installCloseFlush,
    projectPathFor,
    isOpenInGui,
    writeAtomic,
    touchRecent,
    projectSummary,
};
