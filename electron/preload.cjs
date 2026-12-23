const { contextBridge, ipcRenderer } = require('electron');

let flushHandler = null;
ipcRenderer.on('app:flush', async () => {
    try {
        if (flushHandler) await flushHandler();
    } finally {
        ipcRenderer.send('app:flushed');
    }
});

// 关闭窗口时有未提交的修改：交给页面询问；页面没有登记处理时直接关闭。
let transactionsCloseHandler = null;
ipcRenderer.on('app:confirm-transactions', async (_event, tabIds) => {
    let proceed = true;
    try {
        if (transactionsCloseHandler) {
            proceed = (await transactionsCloseHandler(tabIds)) !== false;
        }
    } finally {
        ipcRenderer.send('app:transactions-resolved', proceed);
    }
});

// 第一次连接跳板机：页面显示指纹让用户确认；页面没有登记处理时不信任。
let hostKeyHandler = null;
ipcRenderer.on('ssh:confirm-host-key', async (_event, request) => {
    let trust = false;
    try {
        if (hostKeyHandler) trust = (await hostKeyHandler(request)) === true;
    } finally {
        ipcRenderer.send('ssh:host-key-answer', request?.id, trust);
    }
});

const transactionNoticeListeners = new Set();
ipcRenderer.on('query:transaction-notice', (_event, payload) => {
    transactionNoticeListeners.forEach((listener) => listener(payload));
});

const openRequestListeners = new Set();
ipcRenderer.on('project:open-request', (_event, filePath) => {
    openRequestListeners.forEach((listener) => listener(filePath));
});

const aiEventListeners = new Set();
ipcRenderer.on('ai:event', (_event, payload) => {
    aiEventListeners.forEach((listener) => listener(payload));
});
const aiToolListeners = new Set();
ipcRenderer.on('ai:tool-request', (_event, payload) => {
    aiToolListeners.forEach((listener) => listener(payload));
});
const agentProgressListeners = new Set();
ipcRenderer.on('ai:agent-progress', (_event, payload) => {
    agentProgressListeners.forEach((listener) => listener(payload));
});
const exportProgressListeners = new Set();
ipcRenderer.on('export:progress', (_event, payload) => {
    exportProgressListeners.forEach((listener) => listener(payload));
});
const importProgressListeners = new Set();
ipcRenderer.on('import:progress', (_event, payload) => {
    importProgressListeners.forEach((listener) => listener(payload));
});

// 执行日志：窗口当前打开的项目，随每次执行一起发给主进程；连接信息主进程从连接本身取。
let logProject = null;
const logged = (channel) => (request) =>
    ipcRenderer.invoke(channel, {
        ...request,
        log: logProject
            ? {
                  projectId: logProject.id,
                  projectName: logProject.name,
                  env: logProject.envs?.[request?.connection?.ref?.id],
              }
            : undefined,
    });

contextBridge.exposeInMainWorld('chartdbDesktop', {
    fetchMetadata: (request) =>
        ipcRenderer.invoke('db:fetch-metadata', request),
    chooseSqliteFile: () => ipcRenderer.invoke('db:choose-sqlite-file'),
    ssh: {
        chooseKeyFile: () => ipcRenderer.invoke('ssh:choose-key-file'),
        forgetHost: (host, port) =>
            ipcRenderer.invoke('ssh:forget-host', host, port),
        onConfirmHostKey: (handler) => {
            hostKeyHandler = typeof handler === 'function' ? handler : null;
            return () => {
                if (hostKeyHandler === handler) hostKeyHandler = null;
            };
        },
    },
    execLog: {
        setProject: (project) => {
            logProject =
                project && typeof project.id === 'string' ? project : null;
        },
        list: (request) => ipcRenderer.invoke('exec-log:list', request),
    },
    write: {
        plan: (request) => ipcRenderer.invoke('db:write-plan', request),
        estimate: (request) => ipcRenderer.invoke('db:write-estimate', request),
        execute: logged('db:write-execute'),
        cancel: (request) => ipcRenderer.invoke('db:write-cancel', request),
    },
    tableEdit: {
        info: (request) => ipcRenderer.invoke('db:table-edit-info', request),
        preview: (request) =>
            ipcRenderer.invoke('db:table-edit-preview', request),
        execute: logged('db:table-edit-execute'),
    },
    cliInstall: {
        status: () => ipcRenderer.invoke('cli-install:status'),
        install: () => ipcRenderer.invoke('cli-install:install'),
        remove: () => ipcRenderer.invoke('cli-install:remove'),
    },
    agentInstall: {
        status: () => ipcRenderer.invoke('agent-install:status'),
        preview: (options) =>
            ipcRenderer.invoke('agent-install:preview', options),
        install: (options) =>
            ipcRenderer.invoke('agent-install:install', options),
        remove: (options) =>
            ipcRenderer.invoke('agent-install:remove', options),
    },
    connections: {
        canEncrypt: () => ipcRenderer.invoke('conn:can-encrypt'),
        setPassword: (scope, id, plain) =>
            ipcRenderer.invoke('conn:set-password', scope, id, plain),
        setSessionPassword: (scope, id, plain) =>
            ipcRenderer.invoke('conn:set-session-password', scope, id, plain),
        setSshSecret: (scope, id, plain) =>
            ipcRenderer.invoke('conn:set-ssh-secret', scope, id, plain),
        setSessionSshSecret: (scope, id, plain) =>
            ipcRenderer.invoke('conn:set-session-ssh-secret', scope, id, plain),
        copyPassword: (from, to) =>
            ipcRenderer.invoke('conn:copy-password', from, to),
        remove: (scope, id) => ipcRenderer.invoke('conn:remove', scope, id),
        setGrants: (scope, id, grants, guard) =>
            ipcRenderer.invoke('conn:set-grants', scope, id, grants, guard),
        status: (scope, connections) =>
            ipcRenderer.invoke('conn:status', scope, connections),
        importLegacy: (entries) =>
            ipcRenderer.invoke('conn:import-legacy', entries),
    },
    query: {
        execute: logged('query:execute'),
        explain: logged('query:explain'),
        fetchMore: (request) => ipcRenderer.invoke('query:fetch-more', request),
        cancel: (request) => ipcRenderer.invoke('query:cancel', request),
        closeResult: (request) =>
            ipcRenderer.invoke('query:close-result', request),
        closeTab: (request) => ipcRenderer.invoke('query:close-tab', request),
        commit: (request) => ipcRenderer.invoke('query:commit', request),
        rollback: (request) => ipcRenderer.invoke('query:rollback', request),
        implicitCommit: (request) =>
            ipcRenderer.invoke('query:implicit-commit', request),
        onTransactionNotice: (listener) => {
            transactionNoticeListeners.add(listener);
            return () => transactionNoticeListeners.delete(listener);
        },
        setTransactionsCloseHandler: (handler) => {
            transactionsCloseHandler =
                typeof handler === 'function' ? handler : null;
        },
        cliHistory: (projectId) =>
            ipcRenderer.invoke('cli-history:list', projectId),
        removeCliHistory: (projectId, id) =>
            ipcRenderer.invoke('cli-history:remove', projectId, id),
        clearCliHistory: (projectId) =>
            ipcRenderer.invoke('cli-history:clear', projectId),
    },
    sqlFiles: {
        open: () => ipcRenderer.invoke('sql-file:open'),
        save: (request) => ipcRenderer.invoke('sql-file:save', request),
    },
    aiQuery: {
        schema: (request) => ipcRenderer.invoke('ai-query:schema', request),
        check: (request) => ipcRenderer.invoke('ai-query:check', request),
        run: logged('ai-query:run'),
        plan: (request) => ipcRenderer.invoke('ai-query:plan', request),
        write: logged('ai-query:write'),
        explain: logged('ai-query:explain'),
        cancel: (request) => ipcRenderer.invoke('ai-query:cancel', request),
    },
    catalog: {
        children: (request) => ipcRenderer.invoke('catalog:children', request),
        ddl: (request) => ipcRenderer.invoke('catalog:ddl', request),
    },
    exports: {
        chooseFile: (request) =>
            ipcRenderer.invoke('export:choose-file', request),
        query: logged('export:query'),
        beginResult: (request) =>
            ipcRenderer.invoke('export:begin-result', request),
        writeResult: (request) =>
            ipcRenderer.invoke('export:write-result', request),
        finishResult: (request) =>
            ipcRenderer.invoke('export:finish-result', request),
        cancel: (request) => ipcRenderer.invoke('export:cancel', request),
        reveal: (request) => ipcRenderer.invoke('export:reveal', request),
        onProgress: (listener) => {
            exportProgressListeners.add(listener);
            return () => exportProgressListeners.delete(listener);
        },
    },
    imports: {
        chooseFile: () => ipcRenderer.invoke('import:choose-file'),
        tableInfo: (request) =>
            ipcRenderer.invoke('import:table-info', request),
        preview: (request) => ipcRenderer.invoke('import:preview', request),
        run: logged('import:run'),
        cancel: (request) => ipcRenderer.invoke('import:cancel', request),
        reveal: (request) => ipcRenderer.invoke('import:reveal', request),
        onProgress: (listener) => {
            importProgressListeners.add(listener);
            return () => importProgressListeners.delete(listener);
        },
    },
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
        opened: (filePath) => ipcRenderer.invoke('project:opened', filePath),
        closed: (filePath) => ipcRenderer.invoke('project:closed', filePath),
        onOpenRequest: (listener) => {
            openRequestListeners.add(listener);
            return () => openRequestListeners.delete(listener);
        },
        setFlushHandler: (handler) => {
            flushHandler = typeof handler === 'function' ? handler : null;
        },
    },
    ai: {
        settings: () => ipcRenderer.invoke('ai:settings'),
        saveModel: (model) => ipcRenderer.invoke('ai:save-model', model),
        deleteModel: (id) => ipcRenderer.invoke('ai:delete-model', id),
        setDefaultModel: (id) => ipcRenderer.invoke('ai:set-default-model', id),
        testModel: (draft) => ipcRenderer.invoke('ai:test-model', draft),
        runtimeStatus: () => ipcRenderer.invoke('ai:runtime-status'),
        send: (request) => ipcRenderer.invoke('ai:send', request),
        stop: () => ipcRenderer.invoke('ai:stop'),
        reset: (sessionKey) => ipcRenderer.invoke('ai:reset', sessionKey),
        completeJson: (request) =>
            ipcRenderer.invoke('ai:complete-json', request),
        chats: {
            list: (projectId) => ipcRenderer.invoke('ai:chats:list', projectId),
            read: (projectId, chatId) =>
                ipcRenderer.invoke('ai:chats:read', projectId, chatId),
            save: (projectId, chat) =>
                ipcRenderer.invoke('ai:chats:save', projectId, chat),
            remove: (projectId, chatId) =>
                ipcRenderer.invoke('ai:chats:delete', projectId, chatId),
        },
        skills: {
            list: () => ipcRenderer.invoke('ai:skills:list'),
            read: (source, name) =>
                ipcRenderer.invoke('ai:skills:read', source, name),
            save: (request) => ipcRenderer.invoke('ai:skills:save', request),
            remove: (name) => ipcRenderer.invoke('ai:skills:delete', name),
            validate: (content) =>
                ipcRenderer.invoke('ai:skills:validate', content),
            pickImport: (kind) =>
                ipcRenderer.invoke('ai:skills:pick-import', kind),
            confirmImport: (request) =>
                ipcRenderer.invoke('ai:skills:confirm-import', request),
            cancelImport: (token) =>
                ipcRenderer.invoke('ai:skills:cancel-import', token),
        },
        market: {
            sources: () => ipcRenderer.invoke('ai:market:sources'),
            addSource: (url) => ipcRenderer.invoke('ai:market:add-source', url),
            removeSource: (url) =>
                ipcRenderer.invoke('ai:market:remove-source', url),
            search: (request) =>
                ipcRenderer.invoke('ai:market:search', request),
            read: (source, name) =>
                ipcRenderer.invoke('ai:market:read', source, name),
            prepareInstall: (source, name) =>
                ipcRenderer.invoke('ai:market:prepare-install', source, name),
            confirmInstall: (request) =>
                ipcRenderer.invoke('ai:market:confirm-install', request),
            cancelInstall: (token) =>
                ipcRenderer.invoke('ai:market:cancel-install', token),
        },
        plugins: {
            list: () => ipcRenderer.invoke('ai:plugins:list'),
            search: (request) =>
                ipcRenderer.invoke('ai:plugins:search', request),
            prepareOfficial: (name) =>
                ipcRenderer.invoke('ai:plugins:prepare-official', name),
            prepareGithub: (url, modelId) =>
                ipcRenderer.invoke('ai:plugins:prepare-github', url, modelId),
            confirmInstall: (token) =>
                ipcRenderer.invoke('ai:plugins:confirm-install', token),
            cancelInstall: (token) =>
                ipcRenderer.invoke('ai:plugins:cancel-install', token),
            setEnabled: (name, enabled) =>
                ipcRenderer.invoke('ai:plugins:set-enabled', name, enabled),
            uninstall: (name) =>
                ipcRenderer.invoke('ai:plugins:uninstall', name),
        },
        agents: {
            settings: () => ipcRenderer.invoke('ai:agents:settings'),
            saveSettings: (next) =>
                ipcRenderer.invoke('ai:agents:save-settings', next),
            detect: (agent) => ipcRenderer.invoke('ai:agents:detect', agent),
            pickRepo: () => ipcRenderer.invoke('ai:agents:pick-repo'),
            run: (request) => ipcRenderer.invoke('ai:agents:run', request),
            cancel: (id) => ipcRenderer.invoke('ai:agents:cancel', id),
            onProgress: (listener) => {
                agentProgressListeners.add(listener);
                return () => agentProgressListeners.delete(listener);
            },
        },
        respondTool: (requestId, result) =>
            ipcRenderer.invoke('ai:tool-response', requestId, result),
        onEvent: (listener) => {
            aiEventListeners.add(listener);
            return () => aiEventListeners.delete(listener);
        },
        onToolRequest: (listener) => {
            aiToolListeners.add(listener);
            return () => aiToolListeners.delete(listener);
        },
    },
});
