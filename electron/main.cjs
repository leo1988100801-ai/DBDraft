const {
    app,
    BrowserWindow,
    Menu,
    dialog,
    ipcMain,
    nativeTheme,
    net,
    protocol,
    shell,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { fetchMetadata } = require('./db/index.cjs');
const {
    closeOwner: closeOwnerSessions,
    closeAll: closeAllSessions,
    pendingTransactions,
} = require('./db/sessions.cjs');
const { registerQueryIpc } = require('./db/ipc.cjs');
const { closeAllTunnels } = require('./db/ssh-tunnel.cjs');
const { cancelOwnerExports } = require('./db/export/jobs.cjs');
const { cancelOwnerImports } = require('./db/import/run.cjs');
const {
    registerProjectIpc,
    handleSecondInstance,
    handleOpenFile,
    installCloseFlush,
} = require('./projects.cjs');
const { registerSqlFileIpc } = require('./sql-files.cjs');
const { registerAiIpc } = require('./ai/ai-service.cjs');
const { cliArgsOf, runCliMode } = require('./cli/cli-main.cjs');
const { registerCliHistoryIpc } = require('./cli/cli-history.cjs');
const { registerExecLogIpc, pruneLog } = require('./exec-log.cjs');
const { registerCliInstallIpc } = require('./cli/cli-install.cjs');
const { registerAgentInstallIpc } = require('./cli/agent-install.cjs');
const {
    registerConnectionSecretsIpc,
    withSavedPassword,
    getGrants,
} = require('./connection-secrets.cjs');

const SCHEME = 'app';
const ORIGIN = `${SCHEME}://dbdraft`;
const DIST_DIR = path.join(__dirname, '..', 'dist');
const INDEX_HTML = path.join(DIST_DIR, 'index.html');
const SPLASH_HTML = path.join(DIST_DIR, 'splash.html');
// Keep the splash up long enough not to flash, and never block the main
// window if the renderer fails to paint.
const SPLASH_MIN_MS = 800;
const SPLASH_MAX_MS = 15000;
const IS_MAC = process.platform === 'darwin';
// macOS takes the icon from the app bundle; Linux window managers need a PNG.
const WINDOW_ICON = IS_MAC
    ? undefined
    : path.join(
          DIST_DIR,
          process.platform === 'win32' ? 'favicon.ico' : 'icon-512.png'
      );
// Taskbar grouping and icon cache are keyed by this ID; keep it equal to build.appId.
app.setAppUserModelId('com.dbdraft.desktop');

/**
 * Windows/Linux run without a menu bar. macOS needs an application menu,
 * otherwise Cmd+C/V/A/Q stop working. Undo/redo, Cmd+M etc. are left out
 * because the editor binds those shortcuts itself.
 */
function buildMacMenu() {
    return Menu.buildFromTemplate([
        {
            label: 'DBDraft',
            submenu: [
                { role: 'hide', label: '隐藏 DBDraft' },
                { role: 'hideOthers', label: '隐藏其他' },
                { role: 'unhide', label: '全部显示' },
                { type: 'separator' },
                { role: 'quit', label: '退出 DBDraft' },
            ],
        },
        {
            label: '编辑',
            submenu: [
                { role: 'cut', label: '剪切' },
                { role: 'copy', label: '拷贝' },
                { role: 'paste', label: '粘贴' },
                { role: 'selectAll', label: '全选' },
            ],
        },
        {
            label: '窗口',
            submenu: [
                {
                    label: '最小化',
                    click: (_item, win) => win?.minimize(),
                },
                { role: 'zoom', label: '缩放' },
                { role: 'togglefullscreen', label: '进入/退出全屏' },
                { type: 'separator' },
                { role: 'close', label: '关闭窗口' },
                { role: 'front', label: '前置全部窗口' },
            ],
        },
    ]);
}

// IndexedDB, workers and fetch only work on a standard, secure scheme.
protocol.registerSchemesAsPrivileged([
    {
        scheme: SCHEME,
        privileges: {
            standard: true,
            secure: true,
            supportFetchAPI: true,
            corsEnabled: true,
            stream: true,
        },
    },
]);

function resolveAsset(pathname) {
    const filePath = path.normalize(
        path.join(DIST_DIR, decodeURIComponent(pathname))
    );
    if (!filePath.startsWith(DIST_DIR)) return null;
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        return filePath;
    }
    return INDEX_HTML;
}

function isInternal(url) {
    return url === ORIGIN || url.startsWith(`${ORIGIN}/`);
}

const windowBackground = () =>
    nativeTheme.shouldUseDarkColors ? '#0d0d0d' : '#ffffff';

let mainWindow = null;

function createSplash() {
    if (!fs.existsSync(SPLASH_HTML)) return null;
    const splash = new BrowserWindow({
        width: 440,
        height: 280,
        frame: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        center: true,
        show: false,
        title: 'DBDraft',
        backgroundColor: windowBackground(),
        ...(WINDOW_ICON ? { icon: WINDOW_ICON } : {}),
        webPreferences: { contextIsolation: true, sandbox: true },
    });
    splash.once('ready-to-show', () => splash.show());
    splash.loadFile(SPLASH_HTML, { query: { v: app.getVersion() } });
    return splash;
}

function revealAfterSplash(win, splash) {
    const startedAt = Date.now();
    let revealed = false;
    const reveal = () => {
        if (revealed) return;
        revealed = true;
        clearTimeout(fallback);
        const wait = Math.max(0, SPLASH_MIN_MS - (Date.now() - startedAt));
        setTimeout(() => {
            if (!win.isDestroyed()) win.show();
            if (!splash.isDestroyed()) splash.close();
        }, wait);
    };
    const fallback = setTimeout(reveal, SPLASH_MAX_MS);
    win.once('ready-to-show', reveal);
}

function createWindow({ splash = null } = {}) {
    const win = new BrowserWindow({
        width: 1440,
        height: 900,
        minWidth: 960,
        minHeight: 600,
        title: 'DBDraft',
        show: !splash,
        backgroundColor: windowBackground(),
        ...(WINDOW_ICON ? { icon: WINDOW_ICON } : {}),
        autoHideMenuBar: true,
        webPreferences: {
            preload: path.join(__dirname, 'preload.cjs'),
            contextIsolation: true,
            sandbox: true,
        },
    });

    win.webContents.setWindowOpenHandler(({ url }) => {
        if (isInternal(url)) return { action: 'allow' };
        shell.openExternal(url);
        return { action: 'deny' };
    });

    win.webContents.on('will-navigate', (event, url) => {
        if (isInternal(url)) return;
        event.preventDefault();
        shell.openExternal(url);
    });

    win.webContents.on('context-menu', (_event, params) => {
        const hasSelection = params.selectionText.trim().length > 0;
        if (params.isEditable) {
            Menu.buildFromTemplate([
                { role: 'cut', label: '剪切', enabled: hasSelection },
                { role: 'copy', label: '复制', enabled: hasSelection },
                { role: 'paste', label: '粘贴' },
                { type: 'separator' },
                { role: 'selectAll', label: '全选' },
            ]).popup({ window: win });
        } else if (hasSelection) {
            Menu.buildFromTemplate([{ role: 'copy', label: '复制' }]).popup({
                window: win,
            });
        }
    });

    mainWindow = win;
    // 页面重新加载后标签都没了，它们的数据库会话也一起释放。
    const sessionOwner = win.webContents.id;
    win.webContents.on('did-navigate', () => {
        cancelOwnerExports(sessionOwner).catch(() => {});
        cancelOwnerImports(sessionOwner).catch(() => {});
        closeOwnerSessions(sessionOwner).catch(() => {});
    });
    win.on('closed', () => {
        if (mainWindow === win) mainWindow = null;
        cancelOwnerExports(sessionOwner).catch(() => {});
        cancelOwnerImports(sessionOwner).catch(() => {});
        closeOwnerSessions(sessionOwner).catch(() => {});
    });
    if (splash) revealAfterSplash(win, splash);

    installCloseFlush(win, ipcMain, {
        pendingTransactions: () => pendingTransactions(sessionOwner),
    });
    win.loadURL(process.env.CHARTDB_DEV_URL || `${ORIGIN}/`);
    return win;
}

const guardInternal = (event) => {
    if (!isInternal(event.senderFrame?.url ?? '')) throw new Error('Forbidden');
};

const cliArgs = cliArgsOf(process.argv);

if (cliArgs) {
    runCliMode(cliArgs);
} else if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', (_event, argv) => {
        const win = mainWindow;
        if (!win) return;
        if (win.isMinimized()) win.restore();
        win.focus();
        handleSecondInstance(argv, win);
    });

    // macOS passes double-clicked files here instead of argv; it can fire
    // before the app is ready, so register it at startup.
    app.on('open-file', (event, filePath) => {
        event.preventDefault();
        const win = mainWindow;
        handleOpenFile(filePath, win);
        if (!win && app.isReady()) createWindow();
    });

    app.whenReady().then(() => {
        Menu.setApplicationMenu(IS_MAC ? buildMacMenu() : null);
        const splash = createSplash();

        protocol.handle(SCHEME, (request) => {
            const filePath = resolveAsset(new URL(request.url).pathname);
            if (!filePath) return new Response('Not found', { status: 404 });
            return net.fetch(pathToFileURL(filePath).toString());
        });

        ipcMain.handle('db:fetch-metadata', async (event, request) => {
            if (!isInternal(event.senderFrame?.url ?? '')) {
                throw new Error('Forbidden');
            }
            return fetchMetadata({
                ...request,
                connection: withSavedPassword(request?.connection),
                owner: event.sender.id,
            });
        });
        registerConnectionSecretsIpc(ipcMain, guardInternal);
        registerQueryIpc(ipcMain, guardInternal, {
            withSavedPassword,
            getGrants,
            dialog,
            shell,
            app,
            BrowserWindow,
        });
        registerProjectIpc(ipcMain, guardInternal);
        registerSqlFileIpc(ipcMain, guardInternal, {
            app,
            dialog,
            BrowserWindow,
        });
        registerAiIpc(ipcMain, guardInternal);
        registerCliHistoryIpc(ipcMain, guardInternal);
        registerExecLogIpc(ipcMain, guardInternal);
        setTimeout(pruneLog, 10000).unref?.();
        registerCliInstallIpc(ipcMain, guardInternal);
        registerAgentInstallIpc(ipcMain, guardInternal);

        createWindow({ splash });

        app.on('activate', () => {
            if (!mainWindow) createWindow();
        });
    });

    app.on('window-all-closed', () => {
        if (process.platform !== 'darwin') app.quit();
    });

    app.on('will-quit', () => {
        closeAllSessions()
            .catch(() => {})
            .finally(closeAllTunnels);
    });
}
