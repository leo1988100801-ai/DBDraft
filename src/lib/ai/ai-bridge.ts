export type AiVendor =
    | 'deepseek'
    | 'bailian'
    | 'moonshot'
    | 'zhipu'
    | 'minimax'
    | 'volcengine'
    | 'hunyuan'
    | 'openrouter'
    | 'openai'
    | 'anthropic'
    | 'google'
    | 'azure'
    | 'custom';

/** Wire protocol of a model route. */
export type AiApi = 'openai' | 'anthropic' | 'google' | 'azure';

export const AI_API_LABELS: Record<AiApi, string> = {
    openai: '兼容 OpenAI',
    anthropic: 'Anthropic（Claude）',
    google: 'Google Gemini',
    azure: 'Azure OpenAI',
};

export interface AiModelConfig {
    id: string;
    name: string;
    vendor: AiVendor;
    api: AiApi;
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
    api: AiApi;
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
    /** The official source reads the working tree in development. */
    displayUrl: string;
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

export interface AiPluginTool {
    name: string;
    description: string;
}

export type AiPluginSource =
    | { kind: 'official'; url: string }
    | {
          kind: 'github';
          url: string;
          repo: string;
          ref: string;
          commit: string;
          dir: string;
      };

export interface AiPluginCheck {
    id: 'rules' | 'review' | 'runtime';
    label: string;
    status: 'pass' | 'warn' | 'fail' | 'skip';
    detail: string;
    reasons?: string[];
}

export interface AiPluginManifest {
    name: string;
    title: string;
    description: string;
    version: string;
    databases: string[] | null;
    author: string;
    homepage: string;
    tags: string[];
    entry: string;
    tools: AiPluginTool[];
}

export interface AiInstalledPlugin {
    name: string;
    title: string;
    description: string;
    version: string;
    databases: string[] | null;
    author: string;
    tools: AiPluginTool[];
    source: AiPluginSource;
    enabled: boolean;
    installedAt: string;
    checks: AiPluginCheck[];
    /** Set when the files on disk no longer match; the plugin is not loaded. */
    error?: string;
}

export interface AiMarketPlugin {
    name: string;
    title: string;
    description: string;
    databases: string[] | null;
    version: string;
    author: string;
    tags: string[];
    tools: AiPluginTool[];
    installedVersion?: string;
    /** A plugin with this name was installed from GitHub. */
    conflict?: boolean;
}

export interface AiPluginPreview {
    /** Null when a check failed and the plugin cannot be installed. */
    token: string | null;
    blocked: boolean;
    manifest: AiPluginManifest | null;
    source: AiPluginSource;
    checks: AiPluginCheck[];
    files: { path: string; size: number }[];
    replaces?: { version: string; source: AiPluginSource };
}

export interface AiPluginsBridge {
    list: () => Promise<AiInstalledPlugin[]>;
    search: (request: { query?: string; refresh?: boolean }) => Promise<{
        source: { url: string; title: string; error?: string };
        plugins: AiMarketPlugin[];
    }>;
    prepareOfficial: (name: string) => Promise<AiPluginPreview>;
    prepareGithub: (
        url: string,
        modelId?: string | null
    ) => Promise<AiPluginPreview>;
    confirmInstall: (token: string) => Promise<AiInstalledPlugin[]>;
    cancelInstall: (token: string) => Promise<boolean>;
    setEnabled: (
        name: string,
        enabled: boolean
    ) => Promise<AiInstalledPlugin[]>;
    uninstall: (name: string) => Promise<AiInstalledPlugin[]>;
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

export type AiAgentId = 'cursor' | 'claude' | 'codex' | 'gemini' | 'qwen';

export type AiAgentSettings = Record<
    AiAgentId,
    { path: string; model: string }
>;

export interface AiAgentInfo {
    id: AiAgentId;
    label: string;
    /** Shown in the settings: how to sign in, in the user's own terminal. */
    login: string;
    pathHint: string;
    modelHint: string;
    /** What read-only means for this tool. */
    readOnly: string;
    account: string;
}

export const AI_AGENTS: AiAgentInfo[] = [
    {
        id: 'cursor',
        label: 'Cursor CLI',
        login: 'cursor-agent login',
        pathHint:
            '留空则自动检测，例如 %LOCALAPPDATA%\\cursor-agent 或 ~/.local/bin/cursor-agent',
        modelHint:
            '留空则使用 Cursor 账号的默认模型；可填 cursor-agent --list-models 列出的名称',
        readOnly:
            '以只读（ask）模式运行：不能改文件、不能执行命令。Windows 上没有沙箱，读取范围无法限制在指定目录内。',
        account: 'Cursor 账号',
    },
    {
        id: 'claude',
        label: 'Claude Code',
        login: 'claude',
        pathHint: '留空则自动检测 PATH 中的 claude 或 ~/.local/bin/claude',
        modelHint: '留空则使用默认模型，例如 sonnet、opus',
        readOnly:
            '禁用了执行命令、改写文件和联网工具，只保留读取、搜索类工具；读取范围无法限制在指定目录内。',
        account: 'Claude 账号或 Anthropic API Key',
    },
    {
        id: 'codex',
        label: 'Codex CLI',
        login: 'codex login',
        pathHint: '留空则自动检测 PATH 中的 codex',
        modelHint: '留空则使用 Codex 的默认模型',
        readOnly:
            '以只读沙箱（read-only）运行：可以执行只读命令查看文件，不能写入。Windows 上的沙箱仍是实验功能。',
        account: 'ChatGPT 账号或 OpenAI API Key',
    },
    {
        id: 'gemini',
        label: 'Gemini CLI',
        login: 'gemini',
        pathHint: '留空则自动检测 PATH 中的 gemini',
        modelHint: '留空则使用默认模型，例如 gemini-pro-latest',
        readOnly:
            '以只读的 plan 模式运行：只分析，不改文件、不执行命令；读取范围无法限制在指定目录内。',
        account: 'Google 账号或 Gemini API Key',
    },
    {
        id: 'qwen',
        label: 'Qwen Code',
        login: 'qwen',
        pathHint: '留空则自动检测 PATH 中的 qwen',
        modelHint: '留空则使用 Qwen Code 的默认模型',
        readOnly:
            '以只读的 plan 模式运行：只分析，不改文件、不执行命令；读取范围无法限制在指定目录内。',
        account: 'Qwen Code 登录的账号或 API Key',
    },
];

export const agentInfo = (id: string) =>
    AI_AGENTS.find((agent) => agent.id === id) ?? AI_AGENTS[0];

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
    detect: (agent: AiAgentId) => Promise<AiAgentStatus>;
    pickRepo: () => Promise<string | null>;
    run: (request: {
        id: string;
        agent: AiAgentId;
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
    plugins?: AiPluginsBridge;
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
    api: AiApi;
    baseURL: string;
    models: string[];
    keyHint: string;
    baseURLHint?: string;
    modelHint?: string;
}

export const AI_VENDOR_PRESETS: AiVendorPreset[] = [
    {
        vendor: 'deepseek',
        label: 'DeepSeek',
        api: 'openai',
        baseURL: 'https://api.deepseek.com',
        models: [
            'deepseek-chat',
            'deepseek-reasoner',
            'deepseek-v4-pro',
            'deepseek-flash',
        ],
        keyHint: '在 platform.deepseek.com 的 API Keys 页面创建',
    },
    {
        vendor: 'bailian',
        label: '阿里云百炼（通义千问）',
        api: 'openai',
        baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        models: [
            'qwen3-max',
            'qwen-max',
            'qwen-plus',
            'qwen-turbo',
            'qwen-vl-max',
        ],
        keyHint: '在百炼控制台的「API-KEY 管理」创建',
    },
    {
        vendor: 'moonshot',
        label: '月之暗面 Kimi',
        api: 'openai',
        baseURL: 'https://api.moonshot.cn/v1',
        models: ['kimi-k3.1-pro', 'kimi-k3', 'kimi-k2.6'],
        keyHint: '在 platform.moonshot.cn 的 API Key 管理页面创建',
    },
    {
        vendor: 'zhipu',
        label: '智谱 GLM',
        api: 'openai',
        baseURL: 'https://open.bigmodel.cn/api/paas/v4',
        models: ['glm-5.4', 'glm-5.3', 'glm-5.3-flash'],
        keyHint: '在 bigmodel.cn 的 API Keys 页面创建',
    },
    {
        vendor: 'minimax',
        label: 'MiniMax',
        api: 'anthropic',
        baseURL: 'https://api.minimaxi.com/anthropic',
        models: ['MiniMax-M3', 'MiniMax-M3.1-Flash', 'MiniMax-M2.7'],
        keyHint: '在 MiniMax 开放平台的「接口密钥」页面创建',
    },
    {
        vendor: 'volcengine',
        label: '火山方舟（豆包）',
        api: 'openai',
        baseURL: 'https://ark.cn-beijing.volces.com/api/v3',
        models: [],
        keyHint: '在火山方舟控制台的「API Key 管理」创建',
        modelHint: '方舟控制台里的模型 ID 或推理接入点 ID（ep-…）',
    },
    {
        vendor: 'hunyuan',
        label: '腾讯混元',
        api: 'openai',
        baseURL: 'https://api.hunyuan.cloud.tencent.com/v1',
        models: ['hunyuan-turbos-latest', 'hunyuan-t1-latest'],
        keyHint: '在腾讯云混元控制台的「API KEY 管理」创建',
    },
    {
        vendor: 'openrouter',
        label: 'OpenRouter',
        api: 'openai',
        baseURL: 'https://openrouter.ai/api/v1',
        models: [
            'anthropic/claude-sonnet-5-5',
            'google/gemini-pro-latest',
            'openai/gpt-6.2-sol',
        ],
        keyHint: '在 openrouter.ai 的 Keys 页面创建',
    },
    {
        vendor: 'openai',
        label: 'OpenAI',
        api: 'openai',
        baseURL: 'https://api.openai.com/v1',
        models: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-5.5', 'gpt-4.1'],
        keyHint: '在 platform.openai.com 创建',
    },
    {
        vendor: 'anthropic',
        label: 'Anthropic（Claude）',
        api: 'anthropic',
        baseURL: 'https://api.anthropic.com',
        models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'],
        keyHint: '在 console.anthropic.com 的 API Keys 页面创建',
    },
    {
        vendor: 'google',
        label: 'Google Gemini',
        api: 'google',
        baseURL: 'https://generativelanguage.googleapis.com/v1beta',
        models: [
            'gemini-pro-latest',
            'gemini-flash-latest',
            'gemini-3.1-pro-preview',
        ],
        keyHint: '在 Google AI Studio（aistudio.google.com）创建',
    },
    {
        vendor: 'azure',
        label: 'Azure OpenAI',
        api: 'azure',
        baseURL: '',
        models: [],
        keyHint: 'Azure 门户中该资源的「密钥和终结点」页面里的密钥',
        baseURLHint: 'https://<资源名>.openai.azure.com',
        modelHint: '部署名称（Azure AI Foundry 里创建的部署）',
    },
    {
        vendor: 'custom',
        label: '自定义',
        api: 'openai',
        baseURL: '',
        models: [],
        keyHint: '填写网关提供的密钥',
        baseURLHint: 'https://your-gateway/v1',
    },
];

export const vendorPreset = (vendor: AiVendor) =>
    AI_VENDOR_PRESETS.find((p) => p.vendor === vendor) ??
    AI_VENDOR_PRESETS[AI_VENDOR_PRESETS.length - 1];
