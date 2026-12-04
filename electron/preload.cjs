const { contextBridge, ipcRenderer } = require('electron');

let flushHandler = null;
ipcRenderer.on('app:flush', async () => {
    try {
        if (flushHandler) await flushHandler();
    } finally {
        ipcRenderer.send('app:flushed');
    }
});

const openRequestListeners = new Set();
ipcRenderer.on('project:open-request', (_event, filePath) => {
    openRequestListeners.forEach((listener) => listener(filePath));
});

contextBridge.exposeInMainWorld('chartdbDesktop', {
    fetchMetadata: (request) =>
        ipcRenderer.invoke('db:fetch-metadata', request),
    executeStatements: (request) => ipcRenderer.invoke('db:execute', request),
    canEncryptSecrets: () => ipcRenderer.invoke('secret:available'),
    encryptSecret: (plain) => ipcRenderer.invoke('secret:encrypt', plain),
    decryptSecret: (cipher) => ipcRenderer.invoke('secret:decrypt', cipher),
    projects: {
        chooseNewPath: (suggestedName) =>
            ipcRenderer.invoke('project:choose-new-path', suggestedName),
        chooseOpen: () => ipcRenderer.invoke('project:choose-open'),
        read: (filePath) => ipcRenderer.invoke('project:read', filePath),
        write: (filePath, content) =>
            ipcRenderer.invoke('project:write', filePath, content),
        recent: () => ipcRenderer.invoke('project:recent'),
        removeRecent: (filePath) =>
            ipcRenderer.invoke('project:recent-remove', filePath),
        reveal: (filePath) => ipcRenderer.invoke('project:reveal', filePath),
        takePendingOpen: () => ipcRenderer.invoke('project:take-pending-open'),
        onOpenRequest: (listener) => {
            openRequestListeners.add(listener);
            return () => openRequestListeners.delete(listener);
        },
        setFlushHandler: (handler) => {
            flushHandler = typeof handler === 'function' ? handler : null;
        },
    },
});
