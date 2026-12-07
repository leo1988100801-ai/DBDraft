// One-shot, non-streaming requests in each supported wire protocol. The
// conversation itself runs in the harness; this covers connection tests and
// background JSON tasks in the main process.

const API_TYPES = ['openai', 'anthropic', 'google', 'azure'];

const trimBase = (url) => String(url ?? '').replace(/\/+$/, '');

/** Azure resource URLs are given bare; the v1 API lives under /openai/v1. */
function azureBase(baseURL) {
    const url = new URL(trimBase(baseURL));
    const azureHost =
        /\.(openai\.azure|cognitiveservices\.azure|ai\.azure)\.com$/i;
    if (
        azureHost.test(url.hostname) &&
        /^(\/|\/openai\/?)?$/i.test(url.pathname)
    ) {
        url.pathname = '/openai/v1';
    }
    url.search = '';
    return trimBase(url.toString());
}

/**
 * The harness route for a model. Azure's v1 API speaks Chat Completions with
 * the key as a bearer token and the deployment name as the model.
 */
function harnessRoute(model) {
    switch (model.api) {
        case 'anthropic':
            return { api: 'anthropic-messages', baseURL: model.baseURL };
        case 'google':
            return { api: 'google-generative-ai', baseURL: model.baseURL };
        case 'azure':
            return {
                api: 'openai-completions',
                baseURL: azureBase(model.baseURL),
            };
        default:
            return { api: 'openai-completions', baseURL: model.baseURL };
    }
}

const textOf = (parts) =>
    (Array.isArray(parts) ? parts : [])
        .map((part) => (typeof part?.text === 'string' ? part.text : ''))
        .join('');

function buildRequest({
    api,
    baseURL,
    model,
    apiKey,
    system,
    user,
    maxTokens,
    temperature,
    jsonMode,
}) {
    const json = { 'content-type': 'application/json' };
    const sampling = temperature === undefined ? {} : { temperature };
    switch (api) {
        case 'anthropic':
            return {
                url: `${trimBase(baseURL).replace(/\/v1$/i, '')}/v1/messages`,
                headers: {
                    ...json,
                    'x-api-key': apiKey,
                    'anthropic-version': '2023-06-01',
                },
                body: {
                    model,
                    max_tokens: maxTokens,
                    ...sampling,
                    ...(system ? { system } : {}),
                    messages: [{ role: 'user', content: user }],
                },
                text: (data) =>
                    textOf(
                        (data?.content ?? []).filter((c) => c?.type === 'text')
                    ),
            };
        case 'google':
            return {
                url: `${trimBase(baseURL)}/models/${encodeURIComponent(model)}:generateContent`,
                headers: { ...json, 'x-goog-api-key': apiKey },
                body: {
                    ...(system
                        ? { systemInstruction: { parts: [{ text: system }] } }
                        : {}),
                    contents: [{ role: 'user', parts: [{ text: user }] }],
                    generationConfig: {
                        maxOutputTokens: maxTokens,
                        ...sampling,
                        ...(jsonMode
                            ? { responseMimeType: 'application/json' }
                            : {}),
                    },
                },
                text: (data) => textOf(data?.candidates?.[0]?.content?.parts),
            };
        default:
            return {
                url: `${trimBase(harnessRoute({ api, baseURL }).baseURL)}/chat/completions`,
                headers: { ...json, authorization: `Bearer ${apiKey}` },
                body: {
                    model,
                    max_tokens: maxTokens,
                    ...sampling,
                    ...(jsonMode
                        ? { response_format: { type: 'json_object' } }
                        : {}),
                    messages: [
                        ...(system
                            ? [{ role: 'system', content: system }]
                            : []),
                        { role: 'user', content: user },
                    ],
                },
                text: (data) => data?.choices?.[0]?.message?.content,
            };
    }
}

class HttpError extends Error {
    constructor(status, body) {
        super(`HTTP ${status}${body ? `：${body}` : ''}`);
        this.status = status;
    }
}

/** Sends one request and returns the reply text ('' when there is none). */
async function requestText(options, timeoutMs) {
    const request = buildRequest(options);
    const response = await fetch(request.url, {
        method: 'POST',
        headers: request.headers,
        body: JSON.stringify(request.body),
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
        throw new HttpError(
            response.status,
            (await response.text()).slice(0, 300)
        );
    }
    const text = request.text(await response.json());
    return typeof text === 'string' ? text : '';
}

module.exports = { API_TYPES, HttpError, harnessRoute, requestText };
