const { app, dialog } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');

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

const settingsFile = () =>
    path.join(app.getPath('userData'), 'ai', 'external-agents.json');

function readSettings() {
    try {
        const raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
        const cursor = raw?.cursor ?? {};
        return {
            cursor: {
                path: typeof cursor.path === 'string' ? cursor.path : '',
                model: typeof cursor.model === 'string' ? cursor.model : '',
            },
        };
    } catch {
        return { cursor: { path: '', model: '' } };
    }
}

function saveSettings(next) {
    const cursor = next?.cursor ?? {};
    const value = {
        cursor: {
            path: String(cursor.path ?? '')
                .trim()
                .slice(0, 1000),
            model: String(cursor.model ?? '')
                .trim()
                .slice(0, 200),
        },
    };
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(value, null, 2));
    return value;
}

const versionKey = (name) => {
    const [y, m, d] = name.split('-')[0].split('.');
    return Number(`${y}${m.padStart(2, '0')}${d.padStart(2, '0')}`);
};

/**
 * The Windows installer puts launcher scripts next to a versions folder;
 * running the bundled node directly avoids cmd quoting of the prompt.
 */
function fromInstallDir(dir) {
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

function fromFile(file) {
    if (!fs.existsSync(file)) return null;
    if (fs.statSync(file).isDirectory()) return fromInstallDir(file);
    const ext = path.extname(file).toLowerCase();
    if (ext === '.cmd' || ext === '.ps1' || ext === '.bat') {
        return fromInstallDir(path.dirname(file));
    }
    let real = file;
    try {
        real = fs.realpathSync(file);
    } catch {
        // Keep the given path.
    }
    return { command: real, prefix: [], display: file };
}

function resolveCursor(customPath) {
    if (customPath) {
        const found = fromFile(customPath);
        return found ?? { error: `找不到指定的 Cursor CLI：${customPath}` };
    }
    const candidates = [
        ...(IS_WIN && process.env.LOCALAPPDATA
            ? [path.join(process.env.LOCALAPPDATA, 'cursor-agent')]
            : []),
        onPath(['cursor-agent']),
        ...(IS_WIN
            ? []
            : [path.join(os.homedir(), '.local', 'bin', 'cursor-agent')]),
    ].filter(Boolean);
    for (const candidate of candidates) {
        const found = fromFile(candidate);
        if (found) return found;
    }
    return {
        error: '没有检测到 Cursor CLI。请按 Cursor 官方文档自行安装并在终端运行 cursor-agent login 登录。',
    };
}

/** Environment of the user, minus what Electron adds for itself. */
function agentEnv() {
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
        if (key.startsWith('ELECTRON_') || key === 'NODE_OPTIONS') {
            delete env[key];
        }
    }
    env.CURSOR_INVOKED_AS = 'cursor-agent';
    return env;
}

function detectCursor() {
    const { cursor } = readSettings();
    const target = resolveCursor(cursor.path);
    if (target.error) {
        return Promise.resolve({ available: false, reason: target.error });
    }
    return new Promise((resolve) => {
        execFile(
            target.command,
            [...target.prefix, '--version'],
            { timeout: 20000, windowsHide: true, env: agentEnv() },
            (error, stdout) => {
                if (error) {
                    resolve({
                        available: false,
                        path: target.display,
                        reason: `Cursor CLI 无法运行：${error.message.split('\n')[0]}`,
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

function describeToolCall(toolCall) {
    const key = Object.keys(toolCall ?? {}).find((k) => k.endsWith('ToolCall'));
    if (!key) return null;
    const args = toolCall[key]?.args ?? {};
    const label = {
        readToolCall: '读取',
        globToolCall: '查找文件',
        grepToolCall: '搜索',
        lsToolCall: '列出目录',
        shellToolCall: '尝试执行命令（只读模式下会被拒绝）',
        semSearchToolCall: '语义搜索',
    }[key];
    const detail =
        args.path ??
        args.globPattern ??
        args.pattern ??
        args.query ??
        args.command;
    const text = `${label ?? key.replace(/ToolCall$/, '')}${detail ? `：${String(detail).slice(0, 160)}` : ''}`;
    return text;
}

const NOT_LOGGED_IN =
    /not logged in|log ?in required|unauthori[sz]ed|authenticat|cursor-agent login|agent login/i;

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
function runCursor(request, onProgress) {
    const id = String(request?.id ?? '');
    if (!id) throw new Error('缺少委派标识');
    if (runs.size > 0) throw new Error('已有一个委派正在运行');
    const task = String(request?.task ?? '').trim();
    if (!task) throw new Error('委派任务为空');
    const repoDir = request?.repoDir ? String(request.repoDir) : '';
    if (repoDir && !fs.existsSync(repoDir)) {
        throw new Error(`代码仓库不存在：${repoDir}`);
    }
    const { cursor } = readSettings();
    const target = resolveCursor(cursor.path);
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
        '只读取和分析，不要修改、创建或删除任何文件，也不要执行命令。',
        '最后用简体中文输出结论（Markdown），要具体，涉及表和字段时写出名称。',
    ]
        .filter(Boolean)
        .join('\n');
    const args = [
        ...target.prefix,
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
        ...(cursor.model ? ['--model', cursor.model] : []),
        prompt,
    ];

    return new Promise((resolve) => {
        const started = Date.now();
        const child = spawn(target.command, args, {
            cwd: workspace,
            env: agentEnv(),
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const run = { child, cancelled: false };
        runs.set(id, run);
        let buffer = '';
        let stderr = '';
        let lastText = '';
        let result = null;
        let model = null;

        const finish = (outcome) => {
            if (!runs.has(id)) return;
            runs.delete(id);
            clearTimeout(timer);
            killTree(child);
            fs.rm(tmp, { recursive: true, force: true }, () => {});
            resolve({ ...outcome, durationMs: Date.now() - started, model });
        };

        const handleLine = (line) => {
            let event;
            try {
                event = JSON.parse(line);
            } catch {
                return;
            }
            if (event.type === 'system' && event.model) model = event.model;
            if (event.type === 'tool_call' && event.subtype === 'started') {
                const text = describeToolCall(event.tool_call);
                if (text) onProgress({ id, text });
            } else if (event.type === 'assistant') {
                const text = (event.message?.content ?? [])
                    .filter((c) => c?.type === 'text')
                    .map((c) => c.text)
                    .join('');
                if (text.trim()) lastText = text;
            } else if (event.type === 'result') {
                result = event;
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
                error: `Cursor CLI 启动失败：${error.message}`,
            });
        });
        child.on('close', (code) => {
            if (buffer.trim()) handleLine(buffer.trim());
            if (run.cancelled) {
                finish({ ok: false, cancelled: true, error: '已取消' });
                return;
            }
            if (result && !result.is_error) {
                const text = String(result.result ?? lastText).trim();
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
                result?.result ?? stderr.trim().split('\n').slice(-3).join(' ')
            ).trim();
            finish({
                ok: false,
                error: NOT_LOGGED_IN.test(detail)
                    ? 'Cursor CLI 未登录或登录已过期，请在终端运行 cursor-agent login 后重试。'
                    : `Cursor CLI 执行失败（${code ?? '已终止'}）${detail ? `：${detail.slice(0, 500)}` : ''}`,
            });
        });
        const timer = setTimeout(() => {
            run.cancelled = true;
            killTree(child);
            finish({ ok: false, error: 'Cursor CLI 运行超过 20 分钟，已停止' });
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
        title: '选择代码仓库（Cursor CLI 只读访问）',
        properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
}

module.exports = {
    readSettings,
    saveSettings,
    detectCursor,
    runCursor,
    cancelRun,
    cancelAll,
    pickRepo,
};
