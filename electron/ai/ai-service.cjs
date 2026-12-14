const { app, BrowserWindow } = require('electron');
const { randomUUID } = require('node:crypto');
const settings = require('./ai-settings.cjs');
const { createMcpHost } = require('./mcp-host.cjs');
const { locateRuntime, AiRuntimeProcess } = require('./ai-runtime.cjs');
const { handleProjectFileTool } = require('./project-files.cjs');
const skills = require('./skills.cjs');
const agents = require('./external-agents.cjs');
const market = require('./skill-market.cjs');
const pluginMarket = require('./plugin-market.cjs');
const chatHistory = require('./chat-history.cjs');
const { projectPathFor } = require('../projects.cjs');

const TOOL_TIMEOUT_MS = 120000;
/** Covers waiting for the user's confirmation plus the delegated run. */
const DELEGATE_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_TEXT = 200000;
const MAX_IMAGES = 4;
const MAX_IMAGE_BASE64 = 7 * 1024 * 1024;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

let proc = null;
let activeRun = null;
const dshSessions = new Map();
const pendingTools = new Map();

const emit = (run, payload) => {
    if (!run || run.webContents.isDestroyed()) return;
    run.webContents.send('ai:event', {
        sessionKey: run.sessionKey,
        runId: run.runId,
        ...payload,
    });
};

const rejectPendingTools = (reason) => {
    for (const [id, pending] of pendingTools) {
        clearTimeout(pending.timer);
        pending.resolve({ text: reason, isError: true });
        pendingTools.delete(id);
    }
};

const finishRun = (payload) => {
    const run = activeRun;
    activeRun = null;
    rejectPendingTools('对话已结束');
    if (run) emit(run, payload);
};

function describeMarket({ sources, skills: found }) {
    const failed = sources.filter((s) => s.error);
    const lines = found.slice(0, 50).map((s) =>
        JSON.stringify({
            name: s.name,
            title: s.title,
            description: s.description,
            databases: s.databases ?? '全部',
            version: s.version,
            source: s.source,
            sourceTitle: s.sourceTitle,
            installed: s.installedVersion
                ? `本机已安装 v${s.installedVersion}`
                : s.globalConflict
                  ? '本机已有同名 Skill'
                  : undefined,
        })
    );
    return {
        text: [
            found.length ? lines.join('\n') : '没有找到匹配的 Skill',
            ...failed.map((s) => `来源「${s.title}」读取失败：${s.error}`),
        ].join('\n'),
    };
}

function describePluginMarket({ source, plugins }) {
    const lines = plugins.slice(0, 50).map((p) =>
        JSON.stringify({
            name: p.name,
            title: p.title,
            description: p.description,
            databases: p.databases ?? '全部',
            version: p.version,
            tools: p.tools.map((t) => `${t.name}：${t.description}`),
            installed: p.installedVersion
                ? `已安装 v${p.installedVersion}`
                : p.conflict
                  ? '本机已有同名插件（来自 GitHub）'
                  : undefined,
        })
    );
    return {
        text: source.error
            ? `官方插件市场读取失败：${source.error}`
            : plugins.length
              ? lines.join('\n')
              : '官方插件市场里没有匹配的插件',
        isError: !!source.error,
    };
}

const mcpHost = createMcpHost({
    callTool: (name, args) =>
        new Promise((resolve) => {
            const run = activeRun;
            if (!run || run.webContents.isDestroyed()) {
                resolve({ text: '当前没有打开的项目', isError: true });
                return;
            }
            const fileResult = handleProjectFileTool(name, args, {
                projectPath: projectPathFor(run.webContents),
                allowed: run.allowProjectFiles,
            });
            if (fileResult) {
                resolve(fileResult);
                return;
            }
            if (
                name === 'search_skill_market' ||
                name === 'search_plugin_market'
            ) {
                (name === 'search_skill_market'
                    ? market.search({ query: args?.query }).then(describeMarket)
                    : pluginMarket
                          .search({ query: args?.query })
                          .then(describePluginMarket)
                )
                    .then(resolve)
                    .catch((error) =>
                        resolve({
                            text: `搜索失败：${error?.message ?? error}`,
                            isError: true,
                        })
                    );
                return;
            }
            const requestId = randomUUID();
            const timer = setTimeout(
                () => {
                    pendingTools.delete(requestId);
                    resolve({ text: '编辑器没有响应', isError: true });
                },
                name === 'delegate_to_agent' ||
                    name === 'install_skill' ||
                    name === 'install_plugin' ||
                    name === 'run_query'
                    ? DELEGATE_TIMEOUT_MS
                    : TOOL_TIMEOUT_MS
            );
            pendingTools.set(requestId, { resolve, timer, run });
            run.webContents.send('ai:tool-request', {
                requestId,
                sessionKey: run.sessionKey,
                name,
                args,
            });
        }),
});

function handleBridgeMessage(message) {
    const run = activeRun;
    if (!run || message?.runId !== run.runId) return;
    switch (message.type) {
        case 'session':
            dshSessions.set(run.sessionKey, message.sessionId);
            emit(run, {
                type: 'session',
                sessionId: message.sessionId,
                resumeFailed: !!message.resumeFailed,
            });
            break;
        case 'event':
            emit(run, { type: 'event', event: message.event });
            break;
        case 'done':
            finishRun({
                type: 'done',
                finishReason: message.finishReason,
            });
            break;
        case 'run-error':
            finishRun({ type: 'error', error: message.error });
            break;
        default:
            break;
    }
}

function handleBridgeExit(exited) {
    if (proc === exited) proc = null;
    if (activeRun?.proc === exited) {
        finishRun({ type: 'error', error: 'AI 运行环境意外退出，请重试' });
    }
}

function sanitizeContent(content) {
    if (!Array.isArray(content) || content.length === 0) {
        throw new Error('消息内容为空');
    }
    let images = 0;
    return content.map((block) => {
        if (block?.type === 'text' && typeof block.text === 'string') {
            return { type: 'text', text: block.text.slice(0, MAX_TEXT) };
        }
        if (
            block?.type === 'image' &&
            IMAGE_TYPES.includes(block.mimeType) &&
            typeof block.data === 'string' &&
            block.data.length <= MAX_IMAGE_BASE64
        ) {
            images++;
            if (images > MAX_IMAGES) {
                throw new Error(`一次最多发送 ${MAX_IMAGES} 张图片`);
            }
            return {
                type: 'image',
                data: block.data,
                mimeType: block.mimeType,
                ...(typeof block.name === 'string'
                    ? { name: block.name.slice(0, 200) }
                    : {}),
            };
        }
        throw new Error('不支持的消息内容');
    });
}

const resumeId = (value) =>
    typeof value === 'string' && /^[\w.-]{1,128}$/.test(value) ? value : null;

async function send(webContents, request) {
    if (activeRun) throw new Error('上一条消息还在处理中');
    const sessionKey = String(request?.sessionKey ?? '');
    if (!sessionKey) throw new Error('缺少会话标识');
    const content = sanitizeContent(request?.content);
    const model = settings.resolveModel(request?.modelId);
    if (!model) throw new Error('还没有配置模型，请先在 AI 设置里添加');
    if (!model.apiKey)
        throw new Error(`模型「${model.name}」没有可用的 API Key`);
    const runtime = locateRuntime({ refresh: !proc });
    if (!runtime.available) throw new Error(runtime.reason);
    const mcp = await mcpHost.start();
    const databaseType = String(request?.databaseType ?? 'generic');
    const effectiveSkills = skills.prepareEffectiveSkills({
        databaseType,
        projectSkills: request?.projectSkills,
        disabled: request?.disabledSkills,
    });

    const plugins = pluginMarket.runtimePlugins();
    const signature = AiRuntimeProcess.signature(
        model,
        effectiveSkills,
        plugins
    );
    if (proc && proc.signature !== signature) {
        proc.stop();
        proc = null;
    }
    proc ??= new AiRuntimeProcess({
        runtime,
        model,
        mcp,
        skills: effectiveSkills,
        plugins,
        onMessage: handleBridgeMessage,
        onExit: handleBridgeExit,
    });

    const current = proc;
    const run = {
        runId: randomUUID(),
        sessionKey,
        webContents,
        allowProjectFiles: request?.allowProjectFiles === true,
        proc: current,
    };
    activeRun = run;
    emit(run, { type: 'status', status: 'starting' });
    current
        .start()
        .then(() => {
            if (activeRun !== run) return;
            emit(run, { type: 'status', status: 'running' });
            current.run({
                runId: run.runId,
                sessionId:
                    dshSessions.get(sessionKey) ??
                    resumeId(request?.resumeSessionId),
                content,
            });
        })
        .catch((error) => {
            if (proc === current) proc = null;
            if (activeRun === run) {
                finishRun({
                    type: 'error',
                    error: String(error?.message ?? error),
                });
            }
        });
    return { runId: run.runId };
}

function stopRun() {
    if (!activeRun) return false;
    proc?.stop();
    proc = null;
    agents.cancelAll();
    finishRun({ type: 'stopped' });
    return true;
}

function registerAiIpc(ipcMain, guard) {
    const handle = (channel, fn) =>
        ipcMain.handle(channel, (event, ...args) => {
            guard(event);
            return fn(event, ...args);
        });

    handle('ai:settings', () => settings.publicSettings());
    handle('ai:save-model', (_e, model) => {
        const result = settings.saveModel(model);
        proc?.stop();
        proc = null;
        return result;
    });
    handle('ai:delete-model', (_e, id) => settings.deleteModel(String(id)));
    handle('ai:set-default-model', (_e, id) =>
        settings.setDefaultModel(String(id))
    );
    handle('ai:test-model', (_e, draft) => settings.testModel(draft));
    handle('ai:runtime-status', () => {
        const runtime = locateRuntime({ refresh: true });
        return {
            available: runtime.available,
            reason: runtime.reason,
            nodeVersion: runtime.node?.version ?? null,
        };
    });
    handle('ai:send', (event, request) => send(event.sender, request));
    handle('ai:stop', () => stopRun());
    handle('ai:reset', (_e, sessionKey) => {
        dshSessions.delete(String(sessionKey));
        return true;
    });
    handle('ai:complete-json', (_e, request) => settings.completeJson(request));
    handle('ai:chats:list', (_e, projectId) => chatHistory.list(projectId));
    handle('ai:chats:read', (_e, projectId, chatId) =>
        chatHistory.read(projectId, chatId)
    );
    handle('ai:chats:save', (_e, projectId, chat) =>
        chatHistory.save(projectId, chat)
    );
    handle('ai:chats:delete', (_e, projectId, chatId) =>
        chatHistory.remove(projectId, chatId)
    );
    handle('ai:skills:list', () => skills.listSkills());
    handle('ai:skills:read', (_e, source, name) =>
        skills.readSkill(String(source), String(name))
    );
    handle('ai:skills:save', (_e, request) => skills.saveGlobal(request));
    handle('ai:skills:delete', (_e, name) => {
        market.forget(String(name));
        return skills.deleteGlobal(String(name));
    });
    handle('ai:market:sources', () => market.sources());
    handle('ai:market:add-source', (_e, url) => market.addSource(url));
    handle('ai:market:remove-source', (_e, url) =>
        market.removeSource(String(url))
    );
    handle('ai:market:search', (_e, request) => market.search(request));
    handle('ai:market:read', (_e, source, name) =>
        market.readContent(String(source), String(name))
    );
    handle('ai:market:prepare-install', (_e, source, name) =>
        market.prepareInstall(String(source), String(name))
    );
    handle('ai:market:confirm-install', (_e, request) =>
        market.confirmInstall(request)
    );
    handle('ai:market:cancel-install', (_e, token) =>
        market.cancelInstall(String(token))
    );
    handle('ai:plugins:list', () => pluginMarket.list());
    handle('ai:plugins:search', (_e, request) => pluginMarket.search(request));
    handle('ai:plugins:prepare-official', (_e, name) =>
        pluginMarket.prepareOfficial(String(name))
    );
    handle('ai:plugins:prepare-github', (_e, url, modelId) =>
        pluginMarket.prepareGithub(
            String(url),
            modelId ? String(modelId) : undefined
        )
    );
    handle('ai:plugins:confirm-install', (_e, token) =>
        pluginMarket.confirmInstall(String(token))
    );
    handle('ai:plugins:cancel-install', (_e, token) =>
        pluginMarket.cancelInstall(String(token))
    );
    handle('ai:plugins:set-enabled', (_e, name, enabled) =>
        pluginMarket.setEnabled(String(name), !!enabled)
    );
    handle('ai:plugins:uninstall', (_e, name) =>
        pluginMarket.uninstall(String(name))
    );
    handle('ai:skills:validate', (_e, content) => {
        try {
            return { ok: true, meta: skills.validateSkill(String(content)) };
        } catch (error) {
            return { ok: false, error: String(error?.message ?? error) };
        }
    });
    handle('ai:skills:pick-import', (event, kind) =>
        skills.pickImport(BrowserWindow.fromWebContents(event.sender), kind)
    );
    handle('ai:skills:confirm-import', (_e, request) =>
        skills.confirmImport(request)
    );
    handle('ai:skills:cancel-import', (_e, token) =>
        skills.cancelImport(String(token))
    );
    handle('ai:agents:settings', () => agents.readSettings());
    handle('ai:agents:save-settings', (_e, next) => agents.saveSettings(next));
    handle('ai:agents:detect', (_e, agent) => agents.detect(agent));
    handle('ai:agents:pick-repo', (event) =>
        agents.pickRepo(BrowserWindow.fromWebContents(event.sender))
    );
    handle('ai:agents:run', (event, request) =>
        agents.runAgent(request, (progress) => {
            if (!event.sender.isDestroyed()) {
                event.sender.send('ai:agent-progress', progress);
            }
        })
    );
    handle('ai:agents:cancel', (_e, id) => agents.cancelRun(String(id)));
    handle('ai:tool-response', (_e, requestId, result) => {
        const pending = pendingTools.get(requestId);
        if (!pending) return false;
        pendingTools.delete(requestId);
        clearTimeout(pending.timer);
        pending.resolve({
            text: String(result?.text ?? ''),
            isError: !!result?.isError,
        });
        return true;
    });

    app.on('before-quit', () => {
        proc?.stop();
        proc = null;
        agents.cancelAll();
        mcpHost.close();
    });
}

module.exports = { registerAiIpc };
