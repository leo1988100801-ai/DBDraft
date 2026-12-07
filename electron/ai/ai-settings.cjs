const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { API_TYPES, HttpError, requestText } = require('./llm-request.cjs');

/**
 * Model routes live in the user's profile, never in project files. API keys
 * are encrypted with the OS keychain and only decrypted in the main process
 * when a runtime is launched or a connection is tested.
 */
const settingsFile = () =>
    path.join(app.getPath('userData'), 'ai-settings.json');

const emptySettings = () => ({ models: [], defaultModelId: null });

function readSettings() {
    try {
        const data = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
        return {
            // Models saved before protocols existed all spoke Chat Completions.
            models: Array.isArray(data.models)
                ? data.models.map((m) => ({ ...m, api: m.api ?? 'openai' }))
                : [],
            defaultModelId:
                typeof data.defaultModelId === 'string'
                    ? data.defaultModelId
                    : null,
        };
    } catch {
        return emptySettings();
    }
}

function writeSettings(settings) {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
}

const publicModel = ({ encryptedKey, ...model }) => ({
    ...model,
    hasKey: !!encryptedKey,
});

function publicSettings(settings = readSettings()) {
    return {
        models: settings.models.map(publicModel),
        defaultModelId: settings.defaultModelId,
        canEncrypt: safeStorage.isEncryptionAvailable(),
    };
}

const cleanString = (value, max = 500) =>
    typeof value === 'string' ? value.trim().slice(0, max) : '';

const apiOf = (input) =>
    API_TYPES.includes(input?.api) ? input.api : 'openai';

function saveModel(input) {
    const settings = readSettings();
    const id = cleanString(input?.id) || randomUUID();
    const existing = settings.models.find((m) => m.id === id);
    const model = {
        id,
        name: cleanString(input?.name, 100),
        vendor: cleanString(input?.vendor, 40) || 'custom',
        api: apiOf(input),
        baseURL: cleanString(input?.baseURL).replace(/\/+$/, ''),
        model: cleanString(input?.model, 200),
        contextWindow:
            Number.isFinite(Number(input?.contextWindow)) &&
            Number(input.contextWindow) > 0
                ? Math.floor(Number(input.contextWindow))
                : 128000,
        supportsImages: !!input?.supportsImages,
        encryptedKey: existing?.encryptedKey ?? null,
    };
    if (!model.baseURL || !/^https?:\/\//i.test(model.baseURL)) {
        throw new Error('接口地址必须以 http:// 或 https:// 开头');
    }
    if (!model.model) throw new Error('请填写模型名');
    if (!model.name) model.name = model.model;
    const apiKey = cleanString(input?.apiKey, 4000);
    if (apiKey) {
        if (!safeStorage.isEncryptionAvailable()) {
            throw new Error('系统加密不可用，无法安全保存 API Key');
        }
        model.encryptedKey = safeStorage
            .encryptString(apiKey)
            .toString('base64');
    }
    settings.models = existing
        ? settings.models.map((m) => (m.id === id ? model : m))
        : [...settings.models, model];
    if (!settings.defaultModelId) settings.defaultModelId = id;
    writeSettings(settings);
    return publicSettings(settings);
}

function deleteModel(id) {
    const settings = readSettings();
    settings.models = settings.models.filter((m) => m.id !== id);
    if (settings.defaultModelId === id) {
        settings.defaultModelId = settings.models[0]?.id ?? null;
    }
    writeSettings(settings);
    return publicSettings(settings);
}

function setDefaultModel(id) {
    const settings = readSettings();
    if (settings.models.some((m) => m.id === id)) {
        settings.defaultModelId = id;
        writeSettings(settings);
    }
    return publicSettings(settings);
}

function decryptKey(model) {
    if (!model?.encryptedKey || !safeStorage.isEncryptionAvailable()) {
        return null;
    }
    try {
        return safeStorage.decryptString(
            Buffer.from(model.encryptedKey, 'base64')
        );
    } catch {
        return null;
    }
}

/** Resolves a model with its decrypted key; null when it is missing. */
function resolveModel(id) {
    const settings = readSettings();
    const model =
        settings.models.find((m) => m.id === id) ??
        settings.models.find((m) => m.id === settings.defaultModelId);
    if (!model) return null;
    return { ...publicModel(model), apiKey: decryptKey(model) };
}

/**
 * Sends a one-token request in the model's protocol. A draft may carry its
 * own key; otherwise the stored key of the model with the same id is used.
 */
async function testModel(draft) {
    const stored = draft?.id ? resolveModel(draft.id) : null;
    const apiKey = cleanString(draft?.apiKey, 4000) || stored?.apiKey;
    const baseURL = cleanString(draft?.baseURL).replace(/\/+$/, '');
    const model = cleanString(draft?.model, 200);
    if (!baseURL || !model)
        return { ok: false, error: '请先填写接口地址和模型名' };
    if (!apiKey) return { ok: false, error: '请先填写 API Key' };
    const started = Date.now();
    try {
        await requestText(
            {
                api: apiOf(draft),
                baseURL,
                model,
                apiKey,
                user: 'ping',
                maxTokens: 1,
            },
            20000
        );
        return { ok: true, ms: Date.now() - started };
    } catch (error) {
        return {
            ok: false,
            ...(error instanceof HttpError ? { ms: Date.now() - started } : {}),
            error:
                error?.name === 'TimeoutError'
                    ? '连接超时（20 秒）'
                    : String(error?.message ?? error),
        };
    }
}

const MAX_COMPLETE_INPUT = 120000;

/** A single JSON-answer completion, used for background memory upkeep. */
async function completeJson(request) {
    const model = resolveModel(request?.modelId);
    if (!model) return { ok: false, error: '还没有配置模型' };
    if (!model.apiKey) return { ok: false, error: '模型没有可用的 API Key' };
    const system = String(request?.system ?? '').slice(0, 20000);
    const user = String(request?.user ?? '').slice(0, MAX_COMPLETE_INPUT);
    if (!user) return { ok: false, error: '内容为空' };
    const call = (jsonMode) =>
        requestText(
            {
                api: model.api,
                baseURL: model.baseURL,
                model: model.model,
                apiKey: model.apiKey,
                system,
                user,
                maxTokens: 4000,
                temperature: 0.2,
                jsonMode,
            },
            120000
        );
    try {
        let text;
        try {
            text = await call(true);
        } catch (error) {
            // Some compatible routes reject a JSON response format.
            if (error?.status !== 400) throw error;
            text = await call(false);
        }
        if (!text.trim()) return { ok: false, error: '模型没有返回内容' };
        return { ok: true, text };
    } catch (error) {
        return {
            ok: false,
            error:
                error?.name === 'TimeoutError'
                    ? '请求超时（120 秒）'
                    : String(error?.message ?? error),
        };
    }
}

module.exports = {
    completeJson,
    publicSettings,
    saveModel,
    deleteModel,
    setDefaultModel,
    resolveModel,
    testModel,
};
