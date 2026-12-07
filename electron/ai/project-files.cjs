const fs = require('node:fs');
const path = require('node:path');

/**
 * Read-only access to text files next to the project file. Config files
 * that usually hold credentials are never listed or read, and anything that
 * still looks like a secret is masked before it reaches the model.
 */
const TEXT_EXTS = new Set([
    '.sql',
    '.ddl',
    '.dbml',
    '.md',
    '.markdown',
    '.txt',
    '.csv',
    '.tsv',
    '.json',
    '.xml',
    '.yml',
    '.yaml',
    '.prisma',
    '.java',
    '.kt',
    '.scala',
    '.go',
    '.py',
    '.ts',
    '.js',
    '.cs',
    '.php',
    '.rb',
    '.rs',
]);
const SKIP_DIRS = new Set([
    'node_modules',
    'dist',
    'build',
    'target',
    'out',
    'bin',
    'obj',
    'vendor',
    '__pycache__',
]);
const BLOCKED_NAME = /^(\.env|.*\.(pem|key|p12|pfx|keystore|jks))$/i;
const MAX_LIST = 500;
const MAX_DEPTH = 6;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_READ_CHARS = 100000;
const DEFAULT_LINES = 2000;

const SECRET_PATTERNS = [
    [/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-***'],
    [/\b(LTAI|AKIA|AKID)[A-Za-z0-9]{12,}\b/g, '<AccessKeyId>'],
    [
        /\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key(?:[_-]?(?:id|secret))?|secret[_-]?key)(\s*[:=：]\s*)("[^"]*"|'[^']*'|\S+)/gi,
        (_m, key, sep) => `${key}${sep}***`,
    ],
    [/(:\/\/[^:/\s@]+:)[^@\s/]+@/g, '$1***@'],
];

const maskSecrets = (text) =>
    SECRET_PATTERNS.reduce((acc, [re, rep]) => acc.replace(re, rep), text);

const isReadable = (name) =>
    TEXT_EXTS.has(path.extname(name).toLowerCase()) && !BLOCKED_NAME.test(name);

/** Resolves `relative` inside `root`, following symlinks; null if it escapes. */
function resolveInside(root, relative) {
    const realRoot = fs.realpathSync(root);
    const target = path.resolve(realRoot, relative || '.');
    let real;
    try {
        real = fs.realpathSync(target);
    } catch {
        return { error: `找不到 ${relative}` };
    }
    const rel = path.relative(realRoot, real);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
        return { error: '只能访问项目文件夹内的文件' };
    }
    return { real, rel, realRoot };
}

function listFiles(root, args = {}) {
    const start = resolveInside(root, String(args.dir ?? ''));
    if (start.error) return { text: start.error, isError: true };
    const keyword = String(args.keyword ?? '').toLowerCase();
    const files = [];
    let truncated = false;
    const walk = (dir, depth) => {
        if (files.length >= MAX_LIST) {
            truncated = true;
            return;
        }
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (entry.name.startsWith('.')) continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (depth < MAX_DEPTH && !SKIP_DIRS.has(entry.name)) {
                    walk(full, depth + 1);
                }
                continue;
            }
            if (!entry.isFile() || !isReadable(entry.name)) continue;
            const rel = path
                .relative(start.realRoot, full)
                .split(path.sep)
                .join('/');
            if (keyword && !rel.toLowerCase().includes(keyword)) continue;
            if (files.length >= MAX_LIST) {
                truncated = true;
                return;
            }
            let size = 0;
            try {
                size = fs.statSync(full).size;
            } catch {
                continue;
            }
            files.push({ path: rel, size });
        }
    };
    walk(start.real, 0);
    return {
        text: JSON.stringify({
            files,
            ...(truncated ? { truncated: true } : {}),
            note: '只列出 SQL、Markdown、CSV、代码等文本文件；配置和密钥文件不会列出',
        }),
    };
}

function readFile(root, args = {}) {
    const relative = String(args.path ?? '').trim();
    if (!relative) return { text: '缺少 path', isError: true };
    const target = resolveInside(root, relative);
    if (target.error) return { text: target.error, isError: true };
    if (!isReadable(path.basename(target.real))) {
        return {
            text: '只能读取 SQL、Markdown、CSV、代码等文本文件',
            isError: true,
        };
    }
    const stat = fs.statSync(target.real);
    if (!stat.isFile()) return { text: `${relative} 不是文件`, isError: true };
    if (stat.size > MAX_FILE_BYTES) {
        return { text: '文件超过 2 MB，请让用户提供需要的片段', isError: true };
    }
    const lines = fs.readFileSync(target.real, 'utf8').split(/\r?\n/);
    const offset = Math.max(1, Number(args.offset) || 1);
    const limit = Math.min(
        Math.max(1, Number(args.limit) || DEFAULT_LINES),
        DEFAULT_LINES * 5
    );
    let body = lines.slice(offset - 1, offset - 1 + limit).join('\n');
    let cut = false;
    if (body.length > MAX_READ_CHARS) {
        body = body.slice(0, MAX_READ_CHARS);
        cut = true;
    }
    const end = Math.min(lines.length, offset - 1 + limit);
    const more =
        cut || end < lines.length
            ? `\n（共 ${lines.length} 行，本次到第 ${end} 行${cut ? '，内容过长已截断' : ''}；用 offset 继续读取）`
            : '';
    return {
        text: `文件 ${target.rel.split(path.sep).join('/')}（第 ${offset}-${end} 行）：\n${maskSecrets(body)}${more}`,
    };
}

/** Handles the file tools; returns null for tool names it does not own. */
function handleProjectFileTool(name, args, { projectPath, allowed }) {
    if (name !== 'list_project_files' && name !== 'read_project_file') {
        return null;
    }
    if (!allowed) {
        return {
            text: '用户没有允许读取项目文件夹。可以请用户在 AI 面板顶部的“项目规范、记忆与文件”里开启，或直接把文件拖进对话框。',
            isError: true,
        };
    }
    if (!projectPath) return { text: '项目还没有保存到磁盘', isError: true };
    const root = path.dirname(projectPath);
    try {
        return name === 'list_project_files'
            ? listFiles(root, args)
            : readFile(root, args);
    } catch (error) {
        return { text: `读取失败：${error?.message ?? error}`, isError: true };
    }
}

module.exports = { handleProjectFileTool, maskSecrets, isReadable };
