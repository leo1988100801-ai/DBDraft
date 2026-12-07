export type AiVendor = 'deepseek' | 'bailian' | 'openai' | 'custom';

export interface AiModelConfig {
    id: string;
    name: string;
    vendor: AiVendor;
    baseURL: string;
    model: string;
    contextWindow: number;
    supportsImages: boolean;
    hasKey: boolean;
}

export interface AiModelDraft {
    id?: string;
    name: string;
    vendor: AiVendor;
    baseURL: string;
    model: string;
    contextWindow?: number;
    supportsImages?: boolean;
    /** Only sent when the user typed a new key. */
    apiKey?: string;
}

export interface AiSettings {
    models: AiModelConfig[];
    defaultModelId: string | null;
    canEncrypt: boolean;
}

export interface AiRuntimeStatus {
    available: boolean;
    reason: string | null;
    nodeVersion: string | null;
}

export interface AiTestResult {
    ok: boolean;
    ms?: number;
    error?: string;
}

export type AiContentBlock =
    | { type: 'text'; text: string }
    | {
          type: 'image';
          data: string;
          mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
          name?: string;
      };

export type AiStreamEvent =
    | {
          type: 'assistant';
          step: number;
          text: string;
          reasoning: string;
          interrupted: boolean;
      }
    | { type: 'tool-call'; callId: string; name: string; arguments: string }
    | {
          type: 'tool-result';
          callId: string;
          isError: boolean;
          text: string;
          reason?: string;
      }
    | { type: 'turn-end'; reason: string | null }
    | { type: 'compaction' };

export type AiEvent = { sessionKey: string; runId: string } & (
    | { type: 'status'; status: 'starting' | 'running' }
    | { type: 'event'; event: AiStreamEvent }
    | { type: 'done'; finishReason: string | null }
    | { type: 'error'; error: string }
    | { type: 'stopped' }
);

export interface AiToolRequest {
    requestId: string;
    sessionKey: string;
    name: string;
    args: unknown;
}

export interface AiBridge {
    settings: () => Promise<AiSettings>;
    saveModel: (model: AiModelDraft) => Promise<AiSettings>;
    deleteModel: (id: string) => Promise<AiSettings>;
    setDefaultModel: (id: string) => Promise<AiSettings>;
    testModel: (draft: AiModelDraft) => Promise<AiTestResult>;
    runtimeStatus: () => Promise<AiRuntimeStatus>;
    send: (request: {
        sessionKey: string;
        modelId?: string | null;
        databaseType: string;
        content: AiContentBlock[];
        allowProjectFiles?: boolean;
    }) => Promise<{ runId: string }>;
    stop: () => Promise<boolean>;
    reset: (sessionKey: string) => Promise<boolean>;
    /** One-shot completion outside the conversation, answering in JSON. */
    completeJson: (request: {
        modelId?: string | null;
        system: string;
        user: string;
    }) => Promise<{ ok: true; text: string } | { ok: false; error: string }>;
    respondTool: (
        requestId: string,
        result: { text: string; isError?: boolean }
    ) => Promise<boolean>;
    onEvent: (listener: (event: AiEvent) => void) => () => void;
    onToolRequest: (listener: (request: AiToolRequest) => void) => () => void;
}

export interface AiVendorPreset {
    vendor: AiVendor;
    label: string;
    baseURL: string;
    models: string[];
    keyHint: string;
}

export const AI_VENDOR_PRESETS: AiVendorPreset[] = [
    {
        vendor: 'deepseek',
        label: 'DeepSeek',
        baseURL: 'https://api.deepseek.com',
        models: ['deepseek-chat', 'deepseek-reasoner'],
        keyHint: '在 platform.deepseek.com 的 API Keys 页面创建',
    },
    {
        vendor: 'bailian',
        label: '阿里云百炼（通义千问）',
        baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        models: ['qwen-max', 'qwen-plus', 'qwen-turbo', 'qwen-vl-max'],
        keyHint: '在百炼控制台的「API-KEY 管理」创建',
    },
    {
        vendor: 'openai',
        label: 'OpenAI',
        baseURL: 'https://api.openai.com/v1',
        models: ['gpt-4.1', 'gpt-4.1-mini'],
        keyHint: '在 platform.openai.com 创建',
    },
    {
        vendor: 'custom',
        label: '自定义（兼容 OpenAI 接口）',
        baseURL: '',
        models: [],
        keyHint: '填写网关提供的密钥',
    },
];

export const vendorPreset = (vendor: AiVendor) =>
    AI_VENDOR_PRESETS.find((p) => p.vendor === vendor) ??
    AI_VENDOR_PRESETS[AI_VENDOR_PRESETS.length - 1];
