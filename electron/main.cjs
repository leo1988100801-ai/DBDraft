const {
    app,
    BrowserWindow,
    Menu,
    ipcMain,
    net,
    protocol,
    safeStorage,
    shell,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { fetchMetadata, executeStatements } = require('./db-metadata.cjs');
const {
    registerProjectIpc,
    handleSecondInstance,
    installCloseFlush,
} = require('./projects.cjs');

const SCHEME = 'app';
const ORIGIN = `${SCHEME}://dbdraft`;
const DIST_DIR = path.join(__dirname, '..', 'dist');
const INDEX_HTML = path.join(DIST_DIR, 'index.html');
const WINDOW_ICON = path.join(DIST_DIR, 'favicon.ico');
// Taskbar grouping and icon cache are keyed by this ID; keep it equal to build.appId.
app.setAppUserModelId('com.dbdraft.desktop');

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

function createWindow() {
    const win = new BrowserWindow({
        width: 1440,
        height: 900,
        minWidth: 960,
        minHeight: 600,
        title: 'DBDraft',
        icon: WINDOW_ICON,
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

    installCloseFlush(win, ipcMain);
    win.loadURL(process.env.CHARTDB_DEV_URL || `${ORIGIN}/`);
    return win;
}

const guardInternal = (event) => {
    if (!isInternal(event.senderFrame?.url ?? '')) throw new Error('Forbidden');
};

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', (_event, argv) => {
        const [win] = BrowserWindow.getAllWindows();
        if (!win) return;
        if (win.isMinimized()) win.restore();
        win.focus();
        handleSecondInstance(argv, win);
    });

    app.whenReady().then(() => {
        Menu.setApplicationMenu(null);

        protocol.handle(SCHEME, (request) => {
            const filePath = resolveAsset(new URL(request.url).pathname);
            if (!filePath) return new Response('Not found', { status: 404 });
            return net.fetch(pathToFileURL(filePath).toString());
        });

        ipcMain.handle('db:fetch-metadata', async (event, request) => {
            if (!isInternal(event.senderFrame?.url ?? '')) {
                throw new Error('Forbidden');
            }
            return fetchMetadata(request);
        });
        ipcMain.handle('db:execute', async (event, request) => {
            if (!isInternal(event.senderFrame?.url ?? ''))
                throw new Error('Forbidden');
            return executeStatements(request);
        });

        // Saved connection passwords are encrypted with the OS keychain
        // (DPAPI on Windows); the renderer only ever stores the ciphertext.
        ipcMain.handle('secret:available', (event) => {
            if (!isInternal(event.senderFrame?.url ?? ''))
                throw new Error('Forbidden');
            return safeStorage.isEncryptionAvailable();
        });
        ipcMain.handle('secret:encrypt', (event, plain) => {
            if (!isInternal(event.senderFrame?.url ?? ''))
                throw new Error('Forbidden');
            if (!safeStorage.isEncryptionAvailable()) return null;
            return safeStorage.encryptString(String(plain)).toString('base64');
        });
        ipcMain.handle('secret:decrypt', (event, cipher) => {
            if (!isInternal(event.senderFrame?.url ?? ''))
                throw new Error('Forbidden');
            if (!safeStorage.isEncryptionAvailable()) return null;
            try {
                return safeStorage.decryptString(
                    Buffer.from(String(cipher), 'base64')
                );
            } catch {
                return null;
            }
        });

        registerProjectIpc(ipcMain, guardInternal);

        createWindow();

        app.on('activate', () => {
            if (BrowserWindow.getAllWindows().length === 0) createWindow();
        });
    });

    app.on('window-all-closed', () => {
        if (process.platform !== 'darwin') app.quit();
    });
}
