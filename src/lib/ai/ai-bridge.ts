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
    | { type: 'session'; sessionId: string; resumeFailed: boolean }
);

export interface AiChatSummary {
    id: string;
    title: string;
    createdAt: number;
    updatedAt: number;
    /** Number of user messages. */
    messages: number;
}

export interface AiChatsBridge {
    list: (projectId: string) => Promise<AiChatSummary[]>;
    read: (projectId: string, chatId: string) => Promise<unknown>;
    save: (projectId: string, chat: unknown) => Promise<AiChatSummary>;
    remove: (projectId: string, chatId: string) => Promise<AiChatSummary[]>;
}

export interface AiToolRequest {
    requestId: string;
    sessionKey: string;
    name: string;
    args: unknown;
}

export interface AiSkillInfo {
    name: string;
    description: string;
    /** Null when the skill applies to every database type. */
    databases: string[] | null;
    source: 'builtin' | 'global';
    files: string[];
    error?: string;
}

export interface AiSkillList {
    builtin: AiSkillInfo[];
    global: AiSkillInfo[];
}

export interface AiSkillImportPreview {
    token: string;
    source: string;
    content: string;
    meta: Pick<AiSkillInfo, 'name' | 'description' | 'databases'> | null;
    error: string | null;
    files: { path: string; size: number }[];
    skipped: string[];
    conflicts: ('builtin' | 'global')[];
    /** Set when the package comes from a skill market source. */
    market?: {
        source: string;
        sourceTitle: string;
        version: string;
        official: boolean;
    };
}

export interface AiMarketSource {
    url: string;
    title: string;
    official: boolean;
    error?: string;
}

export interface AiMarketSkill {
    source: string;
    sourceTitle: string;
    official: boolean;
    name: string;
    title: string;
    description: string;
    databases: string[] | null;
    version: string;
    author: string;
    tags: string[];
    files: number;
    /** Version installed on this computer from this source. */
    installedVersion?: string;
    /** A global skill with this name exists but came from elsewhere. */
    globalConflict?: boolean;
}

export interface AiMarketBridge {
    sources: () => Promise<AiMarketSource[]>;
    addSource: (url: string) => Promise<AiMarketSource[]>;
    removeSource: (url: string) => Promise<AiMarketSource[]>;
    search: (request: {
        query?: string;
        source?: string;
        refresh?: boolean;
    }) => Promise<{ sources: AiMarketSource[]; skills: AiMarketSkill[] }>;
    read: (source: string, name: string) => Promise<string>;
    prepareInstall: (
        source: string,
        name: string
    ) => Promise<AiSkillImportPreview>;
    confirmInstall: (request: {
        token: string;
        content?: string;
    }) => Promise<AiSkillList>;
    cancelInstall: (token: string) => Promise<boolean>;
}

export interface AiSkillsBridge {
    list: () => Promise<AiSkillList>;
    read: (
        source: 'builtin' | 'global',
        name: string
    ) => Promise<AiSkillInfo & { content: string }>;
    save: (request: {
        content: string;
        originalName?: string;
    }) => Promise<AiSkillList>;
    remove: (name: string) => Promise<AiSkillList>;
    validate: (content: string) => Promise<
        | {
              ok: true;
              meta: Pick<AiSkillInfo, 'name' | 'description' | 'databases'>;
          }
        | { ok: false; error: string }
    >;
    pickImport: (
        kind: 'folder' | 'file' | 'zip'
    ) => Promise<AiSkillImportPreview | null>;
    confirmImport: (request: {
        token: string;
        content?: string;
    }) => Promise<AiSkillList>;
    cancelImport: (token: string) => Promise<boolean>;
}

export interface AiAgentSettings {
    cursor: { path: string; model: string };
}

export interface AiAgentStatus {
    available: boolean;
    path?: string;
    version?: string;
    reason?: string;
}

export type AiAgentRunResult =
    | { ok: true; text: string; durationMs: number; model: string | null }
    | {
          ok: false;
          error: string;
          cancelled?: boolean;
          durationMs: number;
          model: string | null;
      };

export interface AiAgentsBridge {
    settings: () => Promise<AiAgentSettings>;
    saveSettings: (next: AiAgentSettings) => Promise<AiAgentSettings>;
    detect: () => Promise<AiAgentStatus>;
    pickRepo: () => Promise<string | null>;
    run: (request: {
        id: string;
        task: string;
        files: { name: string; content: string }[];
        repoDir?: string;
    }) => Promise<AiAgentRunResult>;
    cancel: (id: string) => Promise<boolean>;
    onProgress: (
        listener: (progress: { id: string; text: string }) => void
    ) => () => void;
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
        projectSkills?: { name: string; content: string }[];
        disabledSkills?: string[];
        /** Harness session to resume when the main process has none. */
        resumeSessionId?: string;
    }) => Promise<{ runId: string }>;
    stop: () => Promise<boolean>;
    reset: (sessionKey: string) => Promise<boolean>;
    chats?: AiChatsBridge;
    skills: AiSkillsBridge;
    agents?: AiAgentsBridge;
    market?: AiMarketBridge;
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
