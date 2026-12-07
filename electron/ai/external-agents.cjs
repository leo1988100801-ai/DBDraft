const { app, dialog } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { locateRuntime } = require('./ai-runtime.cjs');

/**
 * Delegation to agents the user installed and signed in to themselves.
 * DBDraft never stores, reads or passes their credentials: the CLI runs with
 * the user's own environment and configuration.
 */

const IS_WIN = process.platform === 'win32';
const RUN_TIMEOUT_MS = 20 * 60 * 1000;
const MAX_RESULT = 20000;
const MAX_FILES = 20;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const VERSION_DIR_RE =
    /^\d{4}\.\d{1,2}\.\d{1,2}(-\d{2}-\d{2}-\d{2})?-[a-f0-9]+$/;

const KICKOFF = '按上面的说明完成任务。';

const homeBin = (name) =>
    path.join(os.homedir(), '.local', 'bin', IS_WIN ? `${name}.exe` : name);

/**
 * Every agent runs non-interactively, read-only, and prints JSON lines.
 * Cursor takes the prompt as an argument; the others read it from stdin.
 */
const AGENTS = {
    cursor: {
        label: 'Cursor CLI',
        login: '在终端运行 cursor-agent login',
        args: ({ workspace, tmp, repoDir, model, prompt }) => [
            '-p',
            '--mode',
            'ask',
            '--output-format',
            'stream-json',
            '--trust',
            '--workspace',
            workspace,
            ...(repoDir ? ['--add-dir', tmp] : []),
            ...(IS_WIN ? [] : ['--sandbox', 'enabled']),
            ...(model ? ['--model', model] : []),
            prompt,
        ],
    },
    claude: {
        label: 'Claude Code',
        commands: ['claude'],
        extra: () => [homeBin('claude')],
        login: '在终端运行 claude，按提示登录',
        args: ({ tmp, repoDir, model }) => [
            '-p',
            '--output-format',
            'stream-json',
            '--verbose',
            '--disallowedTools',
            'Bash,Edit,MultiEdit,Write,NotebookEdit,WebFetch,WebSearch,Task',
            ...(repoDir ? ['--add-dir', tmp] : []),
            ...(model ? ['--model', model] : []),
        ],
    },
    codex: {
        label: 'Codex CLI',
        commands: ['codex'],
        login: '在终端运行 codex login',
        args: ({ workspace, model }) => [
            'exec',
            '--json',
            '--sandbox',
            'read-only',
            '--skip-git-repo-check',
            '-C',
            workspace,
            ...(model ? ['-m', model] : []),
            '-',
        ],
    },
    gemini: {
        label: 'Gemini CLI',
        commands: ['gemini'],
        login: '在终端运行 gemini，按提示完成登录',
        // Headless only with -p, whose text is appended to the stdin prompt.
        // An untrusted folder would downgrade plan mode to default.
        args: ({ tmp, repoDir, model }) => [
            '-p',
            KICKOFF,
            '--skip-trust',
            '--approval-mode',
            'plan',
            '--output-format',
            'stream-json',
            ...(model ? ['-m', model] : []),
            ...(repoDir ? ['--include-directories', tmp] : []),
        ],
    },
    qwen: {
        label: 'Qwen Code',
        commands: ['qwen'],
        login: '在终端运行 qwen，按提示完成登录',
        // The positional prompt must precede array options that would take it.
        args: ({ tmp, repoDir, model }) => [
            KICKOFF,
            '--approval-mode',
            'plan',
            '--output-format',
            'stream-json',
            ...(model ? ['-m', model] : []),
            ...(repoDir ? ['--include-directories', tmp] : []),
        ],
    },
};

const AGENT_IDS = Object.keys(AGENTS);

const agentDef = (id) => {
    const def = AGENTS[id];
    if (!def) throw new Error(`不支持的外部 Agent：${id}`);
    return def;
};

const settingsFile = () =>
    path.join(app.getPath('userData'), 'ai', 'external-agents.json');

const cleanEntry = (entry) => ({
    path: String(entry?.path ?? '')
        .trim()
        .slice(0, 1000),
    model: String(entry?.model ?? '')
        .trim()
        .slice(0, 200),
});

function readSettings() {
    let raw = {};
    try {
        raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) ?? {};
    } catch {
        // No settings yet.
    }
    return Object.fromEntries(AGENT_IDS.map((id) => [id, cleanEntry(raw[id])]));
}

function saveSettings(next) {
    const value = Object.fromEntries(
        AGENT_IDS.map((id) => [id, cleanEntry(next?.[id])])
    );
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(value, null, 2));
    return value;
}

const versionKey = (name) => {
    const [y, m, d] = name.split('-')[0].split('.');
    return Number(`${y}${m.padStart(2, '0')}${d.padStart(2, '0')}`);
};

/**
 * The Cursor installer on Windows puts launcher scripts next to a versions
 * folder; running the bundled node directly avoids cmd quoting of the prompt.
 */
function fromCursorInstallDir(dir) {
    const versions = path.join(dir, 'versions');
    if (!fs.existsSync(versions)) return null;
    const latest = fs
        .readdirSync(versions, { withFileTypes: true })
        .filter((e) => e.isDirectory() && VERSION_DIR_RE.test(e.name))
        .map((e) => path.join(versions, e.name))
        .filter(
            (d) =>
                fs.existsSync(path.join(d, 'index.js')) &&
                fs.existsSync(path.join(d, IS_WIN ? 'node.exe' : 'node'))
        )
        .sort(
            (a, b) =>
                versionKey(path.basename(b)) - versionKey(path.basename(a))
        )[0];
    if (!latest) return null;
    return {
        command: path.join(latest, IS_WIN ? 'node.exe' : 'node'),
        prefix: [path.join(latest, 'index.js')],
        display: dir,
    };
}

function onPath(names) {
    const dirs = (process.env.PATH ?? process.env.Path ?? '')
        .split(path.delimiter)
        .filter(Boolean);
    const exts = IS_WIN ? ['.exe', '.cmd', '.ps1', ''] : [''];
    for (const dir of dirs) {
        for (const name of names) {
            for (const ext of exts) {
                const file = path.join(dir, name + ext);
                if (fs.existsSync(file) && fs.statSync(file).isFile()) {
                    return file;
                }
            }
        }
    }
    return null;
}

/** Node for npm shims: the one beside the shim, on PATH, or our runtime's. */
function nodeFor(shimDir) {
    const beside = path.join(shimDir, IS_WIN ? 'node.exe' : 'node');
    if (fs.existsSync(beside)) return beside;
    return onPath(['node']) ?? locateRuntime().node?.path ?? null;
}

/**
 * npm installs Windows launchers (.cmd / .ps1) that start a script or an
 * executable inside node_modules; run that target directly so arguments
 * never pass through cmd.exe.
 */
function fromShim(file) {
    const dir = path.dirname(file);
    const text = fs.readFileSync(file, 'utf8');
    const target = (ext) =>
        text.match(
            new RegExp(
                `(?:%dp0%|%~dp0|\\$basedir)[\\\\/]+([^"'%$\\r\\n]+?\\.(?:${ext}))\\b`,
                'i'
            )
        )?.[1];
    const exe = target('exe');
    if (exe && fs.existsSync(path.join(dir, exe))) {
        return { command: path.join(dir, exe), prefix: [], display: file };
    }
    const script = target('js|cjs|mjs');
    if (script && fs.existsSync(path.join(dir, script))) {
        const node = nodeFor(dir);
        if (!node) return { error: `找不到运行 ${file} 所需的 Node` };
        return {
            command: node,
            prefix: [path.join(dir, script)],
            display: file,
        };
    }
    return null;
}

function fromFile(file, cursor) {
    if (!fs.existsSync(file)) return null;
    if (fs.statSync(file).isDirectory()) {
        return cursor ? fromCursorInstallDir(file) : null;
    }
    const ext = path.extname(file).toLowerCase();
    if (ext === '.cmd' || ext === '.ps1' || ext === '.bat') {
        return cursor
            ? fromCursorInstallDir(path.dirname(file))
            : fromShim(file);
    }
    let real = file;
    try {
        real = fs.realpathSync(file);
    } catch {
        // Keep the given path.
    }
    return { command: real, prefix: [], display: file };
}

function resolveAgent(id, customPath) {
    const def = agentDef(id);
    const cursor = id === 'cursor';
    if (customPath) {
        const found = fromFile(customPath, cursor);
        return found ?? { error: `找不到指定的 ${def.label}：${customPath}` };
    }
    const candidates = cursor
        ? [
              ...(IS_WIN && process.env.LOCALAPPDATA
                  ? [path.join(process.env.LOCALAPPDATA, 'cursor-agent')]
                  : []),
              onPath(['cursor-agent']),
              ...(IS_WIN ? [] : [homeBin('cursor-agent')]),
          ]
        : [onPath(def.commands), ...(def.extra?.() ?? [])];
    for (const candidate of candidates.filter(Boolean)) {
        const found = fromFile(candidate, cursor);
        if (found) return found;
    }
    return {
        error: `没有检测到 ${def.label}。请按官方文档自行安装，并${def.login}。`,
    };
}

/** Environment of the user, minus what Electron adds for itself. */
function agentEnv(id) {
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
        if (key.startsWith('ELECTRON_') || key === 'NODE_OPTIONS') {
            delete env[key];
        }
    }
    if (id === 'cursor') env.CURSOR_INVOKED_AS = 'cursor-agent';
    return env;
}

function detect(id = 'cursor') {
    const def = agentDef(id);
    const target = resolveAgent(id, readSettings()[id].path);
    if (target.error) {
        return Promise.resolve({ available: false, reason: target.error });
    }
    return new Promise((resolve) => {
        execFile(
            target.command,
            [...target.prefix, '--version'],
            { timeout: 20000, windowsHide: true, env: agentEnv(id) },
            (error, stdout) => {
                if (error) {
                    resolve({
                        available: false,
                        path: target.display,
                        reason: `${def.label} 无法运行：${error.message.split('\n')[0]}`,
                    });
                    return;
                }
                resolve({
                    available: true,
                    path: target.display,
                    version: String(stdout).trim().split('\n')[0],
                });
            }
        );
    });
}

const safeName = (name) =>
    String(name)
        .replace(/[\\/:*?"<>|]/g, '_')
        .replace(/^\.+/, '_')
        .slice(0, 100) || 'file.txt';

const clip = (value) => String(value).slice(0, 160);

/** The most telling argument of a tool call, for the progress list. */
const toolDetail = (input) => {
    const value =
        input?.file_path ??
        input?.absolute_path ??
        input?.path ??
        input?.dir_path ??
        input?.globPattern ??
        input?.pattern ??
        input?.query ??
        input?.command;
    return value === undefined ? '' : `：${clip(value)}`;
};

const CURSOR_TOOLS = {
    readToolCall: '读取',
    globToolCall: '查找文件',
    grepToolCall: '搜索',
    lsToolCall: '列出目录',
    shellToolCall: '尝试执行命令（只读模式下会被拒绝）',
    semSearchToolCall: '语义搜索',
};

/**
 * Folds one JSON line into the run state. Cursor, Claude Code and Qwen Code
 * share Claude's stream format; Gemini CLI and Codex CLI have their own.
 */
function applyEvent(state, event, onProgress) {
    switch (event.type) {
        case 'system':
        case 'init':
            if (event.model) state.model = event.model;
            return;
        case 'tool_call': {
            if (event.subtype !== 'started') return;
            const key = Object.keys(event.tool_call ?? {}).find((k) =>
                k.endsWith('ToolCall')
            );
            if (!key) return;
            const label = CURSOR_TOOLS[key] ?? key.replace(/ToolCall$/, '');
            onProgress(`${label}${toolDetail(event.tool_call[key]?.args)}`);
            return;
        }
        case 'assistant': {
            const content = event.message?.content ?? [];
            for (const block of content) {
                if (block?.type === 'tool_use') {
                    onProgress(`${block.name}${toolDetail(block.input)}`);
                }
            }
            const text = content
                .filter((c) => c?.type === 'text')
                .map((c) => c.text)
                .join('');
            if (text.trim()) state.text = text;
            return;
        }
        case 'message':
            if (event.role !== 'assistant') return;
            state.text = event.delta
                ? `${state.text}${event.content ?? ''}`
                : String(event.content ?? '');
            return;
        case 'tool_use':
            // Text streamed before a tool call is narration, not the answer.
            state.text = '';
            onProgress(`${event.tool_name}${toolDetail(event.parameters)}`);
            return;
        case 'item.started': {
            const item = event.item ?? {};
            if (item.type === 'command_execution') {
                onProgress(`执行只读命令：${clip(item.command)}`);
            } else if (item.type === 'mcp_tool_call') {
                onProgress(`调用工具：${item.tool ?? ''}`);
            } else if (item.type === 'web_search') {
                onProgress(`网络搜索：${clip(item.query ?? '')}`);
            }
            return;
        }
        case 'item.completed':
            if (event.item?.type === 'agent_message' && event.item.text) {
                state.text = event.item.text;
            }
            return;
        case 'result':
            if (event.status !== undefined) {
                // Gemini CLI: the answer arrived as messages.
                state.result =
                    event.status === 'success'
                        ? { ok: true }
                        : { ok: false, error: event.error?.message };
            } else {
                state.result = event.is_error
                    ? {
                          ok: false,
                          error: event.result || event.error?.message,
                      }
                    : { ok: true, text: event.result };
            }
            return;
        case 'turn.completed':
            state.result = { ok: true };
            return;
        case 'turn.failed':
            state.result = { ok: false, error: event.error?.message };
            return;
        case 'error':
            state.error = event.message ?? event.error?.message ?? '';
            return;
        default:
    }
}

const NOT_LOGGED_IN =
    /not logged in|log ?in required|please (run )?\/?login|unauthori[sz]ed|authenticat|invalid api key|api key not (found|valid)|auth (method|type)|\b401\b/i;

const runs = new Map();

function killTree(child) {
    if (child.exitCode !== null) return;
    if (IS_WIN) {
        execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            windowsHide: true,
        });
    } else {
        child.kill('SIGTERM');
    }
}

/**
 * Runs one read-only delegation. Materials go to a fresh temp folder that is
 * removed afterwards; with a repository the repository is the workspace and
 * the materials folder is added beside it.
 */
function runAgent(request, onProgress) {
    const id = String(request?.id ?? '');
    if (!id) throw new Error('缺少委派标识');
    const agent = String(request?.agent ?? 'cursor');
    const def = agentDef(agent);
    if (runs.size > 0) throw new Error('已有一个委派正在运行');
    const task = String(request?.task ?? '').trim();
    if (!task) throw new Error('委派任务为空');
    const repoDir = request?.repoDir ? String(request.repoDir) : '';
    if (repoDir && !fs.existsSync(repoDir)) {
        throw new Error(`代码仓库不存在：${repoDir}`);
    }
    const settings = readSettings()[agent];
    const target = resolveAgent(agent, settings.path);
    if (target.error) throw new Error(target.error);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dbdraft-agent-'));
    const files = Array.isArray(request?.files)
        ? request.files.slice(0, MAX_FILES)
        : [];
    for (const file of files) {
        const content = String(file?.content ?? '');
        if (Buffer.byteLength(content) > MAX_FILE_BYTES) continue;
        fs.writeFileSync(path.join(tmp, safeName(file?.name)), content);
    }
    fs.writeFileSync(path.join(tmp, 'TASK.md'), task);

    const workspace = repoDir || tmp;
    const prompt = [
        '你收到一个来自 DBDraft 库稿（数据库设计工具）的只读委派任务。',
        `任务说明在 ${path.join(tmp, 'TASK.md')}，相关材料在同一目录。请先完整阅读 TASK.md 再开始。`,
        repoDir ? `需要时可以只读查阅代码仓库 ${repoDir}。` : '',
        '只读取和分析，不要修改、创建或删除任何文件，也不要执行会改动任何东西的命令。',
        '最后用简体中文输出结论（Markdown），要具体，涉及表和字段时写出名称。',
    ]
        .filter(Boolean)
        .join('\n');
    const viaArgs = agent === 'cursor';
    const args = [
        ...target.prefix,
        ...def.args({
            workspace,
            tmp,
            repoDir,
            model: settings.model,
            prompt,
        }),
    ];

    return new Promise((resolve) => {
        const started = Date.now();
        const child = spawn(target.command, args, {
            cwd: workspace,
            env: agentEnv(agent),
            windowsHide: true,
            stdio: [viaArgs ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        });
        if (!viaArgs) {
            child.stdin.on('error', () => {});
            child.stdin.end(prompt);
        }
        const run = { child, cancelled: false };
        runs.set(id, run);
        const state = { model: null, text: '', result: null, error: '' };
        let buffer = '';
        let stderr = '';
        const progress = (text) => onProgress({ id, text });

        const finish = (outcome) => {
            if (!runs.has(id)) return;
            runs.delete(id);
            clearTimeout(timer);
            killTree(child);
            fs.rm(tmp, { recursive: true, force: true }, () => {});
            resolve({
                ...outcome,
                durationMs: Date.now() - started,
                model: state.model,
            });
        };

        const handleLine = (line) => {
            let event;
            try {
                event = JSON.parse(line);
            } catch {
                return;
            }
            if (event && typeof event === 'object') {
                applyEvent(state, event, progress);
            }
        };

        child.stdout.on('data', (chunk) => {
            buffer += chunk.toString('utf8');
            let index;
            while ((index = buffer.indexOf('\n')) >= 0) {
                const line = buffer.slice(0, index).trim();
                buffer = buffer.slice(index + 1);
                if (line) handleLine(line);
            }
        });
        child.stderr.on('data', (chunk) => {
            stderr = (stderr + chunk.toString('utf8')).slice(-4000);
        });
        child.on('error', (error) => {
            finish({
                ok: false,
                error: `${def.label} 启动失败：${error.message}`,
            });
        });
        child.on('close', (code) => {
            if (buffer.trim()) handleLine(buffer.trim());
            if (run.cancelled) {
                finish({ ok: false, cancelled: true, error: '已取消' });
                return;
            }
            const text = String(state.result?.text || state.text).trim();
            if (state.result?.ok && text) {
                finish({
                    ok: true,
                    text:
                        text.length > MAX_RESULT
                            ? `${text.slice(0, MAX_RESULT)}\n\n（结果过长，已截断）`
                            : text,
                });
                return;
            }
            const detail = String(
                state.result?.error ||
                    state.error ||
                    stderr.trim().split('\n').slice(-3).join(' ') ||
                    (state.result?.ok ? '没有返回结论' : '')
            ).trim();
            finish({
                ok: false,
                error: NOT_LOGGED_IN.test(detail)
                    ? `${def.label} 未登录或登录已过期，请${def.login}，然后重试。`
                    : `${def.label} 执行失败（${code ?? '已终止'}）${detail ? `：${detail.slice(0, 500)}` : ''}`,
            });
        });
        const timer = setTimeout(() => {
            run.cancelled = true;
            killTree(child);
            finish({
                ok: false,
                error: `${def.label} 运行超过 20 分钟，已停止`,
            });
        }, RUN_TIMEOUT_MS);
    });
}

function cancelRun(id) {
    const run = runs.get(String(id));
    if (!run) return false;
    run.cancelled = true;
    killTree(run.child);
    return true;
}

function cancelAll() {
    for (const id of runs.keys()) cancelRun(id);
}

async function pickRepo(window) {
    const result = await dialog.showOpenDialog(window, {
        title: '选择代码仓库（外部 Agent 只读访问）',
        properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
}

module.exports = {
    AGENT_IDS,
    readSettings,
    saveSettings,
    detect,
    runAgent,
    cancelRun,
    cancelAll,
    pickRepo,
};
