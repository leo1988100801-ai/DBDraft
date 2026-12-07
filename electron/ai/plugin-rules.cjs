const path = require('node:path');
const { builtinModules } = require('node:module');

/**
 * Package and code rules for DBDraft plugins. Plugins may only compute on
 * their tool arguments: no network, files, processes or dynamic code. These
 * checks are text-based and can be evaded; the AI review and the plugin host
 * are the other two layers. Mirrored as scripts/plugin-rules.cjs in the
 * DBDraft-plugins repository; keep both copies identical.
 */

const FORMAT = 1;
const CATEGORY = 'database-design';
const MANIFEST = 'dbdraft-plugin.json';
const MAX_FILES = 30;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024;
const MAX_TOOLS = 20;
const NAME_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const TOOL_RE = /^[a-z][a-z0-9_]{1,29}$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const FILE_EXTS = new Set(['.mjs', '.js', '.json', '.md', '.txt']);
const CODE_EXTS = new Set(['.mjs', '.js']);
const DATABASE_TYPES = [
    'generic',
    'postgresql',
    'mysql',
    'sql_server',
    'mariadb',
    'sqlite',
    'clickhouse',
    'cockroachdb',
    'oracle',
];
/** Built-ins that only compute; anything reaching files, network or processes is refused. */
const NODE_MODULES = new Set([
    'node:assert',
    'node:buffer',
    'node:crypto',
    'node:path',
    'node:string_decoder',
    'node:url',
    'node:util',
]);
const FORBIDDEN = [
    [/\brequire\s*\(/, '使用了 require'],
    [/\bimport\s*\(/, '使用了动态 import()'],
    [/\bimport\.meta\b/, '使用了 import.meta'],
    [/\beval\s*\(/, '使用了 eval'],
    [/\bFunction\s*\(/, '使用了 Function 构造代码'],
    [/\bprocess\b/, '访问了 process'],
    [/\bglobalThis\b/, '访问了 globalThis'],
    [/\bfetch\s*\(/, '使用了 fetch 联网'],
    [/\b(?:WebSocket|XMLHttpRequest|EventSource)\b/, '使用了联网接口'],
    [/\bWebAssembly\b/, '使用了 WebAssembly'],
    [/\b(?:Worker|SharedWorker)\s*\(/, '启动了 Worker'],
];
const MAX_LINE = 1000;
const OPAQUE_LITERAL = /['"`][A-Za-z0-9+/=\\x]{400,}['"`]/;

const text = (value, max) =>
    typeof value === 'string' ? value.trim().slice(0, max) : '';

/** A normalized relative path inside the package, or '' when it escapes. */
function safeRelative(rel) {
    const normalized = path.posix.normalize(
        String(rel ?? '').replaceAll('\\', '/')
    );
    if (
        !normalized ||
        normalized === '.' ||
        normalized.startsWith('../') ||
        normalized === '..' ||
        path.posix.isAbsolute(normalized) ||
        /^[a-zA-Z]:/.test(normalized)
    ) {
        return '';
    }
    return normalized;
}

function parseManifest(raw, problems) {
    let value;
    try {
        value = JSON.parse(String(raw).replace(/^\uFEFF/, ''));
    } catch {
        problems.push(`${MANIFEST} 不是有效的 JSON`);
        return null;
    }
    if (value?.format !== FORMAT) {
        problems.push(`${MANIFEST} 需要 "format": 1`);
    }
    const name = text(value?.name, 64);
    if (!NAME_RE.test(name) || name.length > 30) {
        problems.push(
            'name 只能用小写字母、数字和短横线，以字母开头，最长 30 个字符'
        );
    }
    if (value?.category !== CATEGORY) {
        problems.push(
            `category 必须是 "${CATEGORY}"：DBDraft 只接受数据库设计相关的插件`
        );
    }
    const version = text(value?.version, 40);
    if (!VERSION_RE.test(version)) {
        problems.push('version 需要是 1.2.3 这样的版本号');
    }
    const description = text(value?.description, 500);
    if (!description) problems.push('缺少 description');
    let databases = null;
    if (value?.databases != null) {
        if (
            !Array.isArray(value.databases) ||
            !value.databases.length ||
            value.databases.some((d) => !DATABASE_TYPES.includes(d))
        ) {
            problems.push(
                `databases 只能是 null 或以下值的列表：${DATABASE_TYPES.join('、')}`
            );
        } else {
            databases = [...new Set(value.databases)];
        }
    }
    const entry = safeRelative(value?.entry);
    if (!entry || path.posix.extname(entry) !== '.mjs') {
        problems.push('entry 必须是插件目录里的 .mjs 文件');
    }
    const tools = Array.isArray(value?.tools) ? value.tools : [];
    if (!tools.length || tools.length > MAX_TOOLS) {
        problems.push(`tools 需要声明 1 到 ${MAX_TOOLS} 个工具`);
    }
    const seen = new Set();
    const parsedTools = [];
    for (const tool of tools) {
        const toolName = text(tool?.name, 64);
        const toolDescription = text(tool?.description, 300);
        if (!TOOL_RE.test(toolName)) {
            problems.push(
                `工具名 ${toolName || '（空）'} 只能用小写字母、数字和下划线，以字母开头，最长 30 个字符`
            );
            continue;
        }
        if (seen.has(toolName)) {
            problems.push(`工具 ${toolName} 重复声明`);
            continue;
        }
        if (!toolDescription)
            problems.push(`工具 ${toolName} 缺少 description`);
        seen.add(toolName);
        parsedTools.push({ name: toolName, description: toolDescription });
    }
    return {
        name,
        title: text(value?.title, 100) || name,
        description,
        version,
        databases,
        author: text(value?.author, 100),
        homepage: text(value?.homepage, 300),
        tags: Array.isArray(value?.tags)
            ? value.tags
                  .filter((t) => typeof t === 'string')
                  .map((t) => t.slice(0, 30))
                  .slice(0, 10)
            : [],
        entry,
        tools: parsedTools,
    };
}

const IMPORT_RE =
    /\b(?:import|export)\s+(?:[\w*{}\s,$]+?\s+from\s+)?['"]([^'"]+)['"]/g;

function checkCode(file, source, paths, problems) {
    const lines = source.split(/\r?\n/);
    if (lines.some((line) => line.length > MAX_LINE)) {
        problems.push(
            `${file} 有超过 ${MAX_LINE} 个字符的行：代码疑似经过压缩，请提交可读的源码`
        );
    }
    if (OPAQUE_LITERAL.test(source)) {
        problems.push(`${file} 含有很长的编码字符串：疑似隐藏了内容`);
    }
    for (const [pattern, reason] of FORBIDDEN) {
        if (pattern.test(source)) problems.push(`${file} ${reason}`);
    }
    for (const match of source.matchAll(IMPORT_RE)) {
        const spec = match[1];
        if (spec.startsWith('./') || spec.startsWith('../')) {
            const target = safeRelative(
                path.posix.join(path.posix.dirname(file), spec)
            );
            if (!target || !paths.has(target)) {
                problems.push(`${file} 引用了插件目录外或不存在的文件 ${spec}`);
            }
        } else if (!NODE_MODULES.has(spec)) {
            problems.push(
                spec.startsWith('node:') || builtinModules.includes(spec)
                    ? `${file} 使用了 ${spec}：插件不能读写文件、联网或执行命令，内置模块只能用 ${[...NODE_MODULES].join('、')}`
                    : `${file} 引用了 ${spec}：插件不能带依赖包，需要的代码请直接放进插件目录`
            );
        }
    }
}

/**
 * Checks one plugin package.
 * @param files - `{ path, data }` with paths relative to the plugin root.
 * @returns The parsed manifest (null when unreadable) and every problem found.
 */
function checkPackage(files) {
    const problems = [];
    const list = [];
    let total = 0;
    for (const file of files) {
        const rel = safeRelative(file.path);
        if (!rel) {
            problems.push(`文件路径 ${file.path} 不在插件目录内`);
            continue;
        }
        if (!FILE_EXTS.has(path.posix.extname(rel).toLowerCase())) {
            problems.push(`${rel}：只允许 ${[...FILE_EXTS].join('、')} 文件`);
            continue;
        }
        if (file.data.length > MAX_FILE_BYTES) {
            problems.push(`${rel} 超过 ${MAX_FILE_BYTES / 1024} KB`);
        }
        total += file.data.length;
        list.push({ path: rel, data: file.data });
    }
    if (list.length > MAX_FILES) problems.push(`文件超过 ${MAX_FILES} 个`);
    if (total > MAX_TOTAL_BYTES) {
        problems.push(`文件总大小超过 ${MAX_TOTAL_BYTES / 1024 / 1024} MB`);
    }
    const paths = new Set(list.map((f) => f.path));
    const manifestFile = list.find((f) => f.path === MANIFEST);
    if (!manifestFile) {
        problems.push(`缺少 ${MANIFEST}`);
        return { manifest: null, problems };
    }
    const manifest = parseManifest(
        manifestFile.data.toString('utf8'),
        problems
    );
    for (const file of list) {
        if (!CODE_EXTS.has(path.posix.extname(file.path).toLowerCase()))
            continue;
        checkCode(file.path, file.data.toString('utf8'), paths, problems);
    }
    if (manifest?.entry) {
        const entry = list.find((f) => f.path === manifest.entry);
        if (!entry) {
            problems.push(`找不到入口文件 ${manifest.entry}`);
        } else if (
            !/\bexport\s+const\s+tools\b/.test(entry.data.toString('utf8'))
        ) {
            problems.push(`${manifest.entry} 需要 export const tools`);
        }
    }
    return { manifest, problems };
}

module.exports = {
    checkPackage,
    safeRelative,
    MANIFEST,
    CATEGORY,
    NAME_RE,
    TOOL_RE,
    MAX_FILES,
    MAX_FILE_BYTES,
    MAX_TOTAL_BYTES,
};
