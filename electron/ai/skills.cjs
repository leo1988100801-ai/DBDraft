const { app, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { createHash, randomUUID } = require('node:crypto');

const SKILL_FILE = 'SKILL.md';
const MAX_SKILL_BYTES = 100 * 1024;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 50;
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Attachments are reference material only; shell tools are disabled. */
const ATTACHMENT_EXTS = new Set([
    '.md',
    '.markdown',
    '.txt',
    '.sql',
    '.csv',
    '.tsv',
    '.json',
    '.yml',
    '.yaml',
    '.xml',
]);

/** Built-in skill folders and the database types they apply to. */
const BUILTIN_GROUPS = {
    common: null,
    mysql: ['mysql', 'mariadb'],
    postgresql: ['postgresql', 'cockroachdb'],
    sql_server: ['sql_server'],
    oracle: ['oracle'],
    sqlite: ['sqlite'],
    clickhouse: ['clickhouse'],
};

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

const builtinRoot = () =>
    app.isPackaged
        ? path.join(process.resourcesPath, 'ai-skills')
        : path.join(__dirname, '..', 'electron', 'ai', 'skills');
const globalRoot = () => path.join(app.getPath('userData'), 'ai', 'skills');
const effectiveRoot = () =>
    path.join(app.getPath('userData'), 'ai', 'effective-skills');

/** Reads the frontmatter subset skills use: scalars and short lists. */
function parseSkill(content) {
    const text = String(content).replace(/^\uFEFF/, '');
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
    if (!match) return { meta: {}, body: text, hasFrontmatter: false };
    const meta = {};
    for (const line of match[1].split(/\r?\n/)) {
        const m = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
        if (!m) continue;
        let value = m[2].trim();
        if (/^\[.*\]$/.test(value)) {
            value = value
                .slice(1, -1)
                .split(',')
                .map((v) => v.trim().replace(/^['"]|['"]$/g, ''))
                .filter(Boolean);
        } else {
            value = value.replace(/^['"]|['"]$/g, '');
        }
        meta[m[1]] = value;
    }
    return {
        meta,
        body: text.slice(match[0].length),
        hasFrontmatter: true,
    };
}

const databasesOf = (meta) => {
    const raw = meta.databases;
    const list = Array.isArray(raw)
        ? raw
        : typeof raw === 'string' && raw.trim()
          ? raw.split(',').map((s) => s.trim())
          : [];
    const valid = list.filter((d) => DATABASE_TYPES.includes(d));
    return valid.length ? valid : null;
};

/** Validates a SKILL.md; returns its metadata or throws a readable error. */
function validateSkill(content) {
    if (Buffer.byteLength(content, 'utf8') > MAX_SKILL_BYTES) {
        throw new Error(`SKILL.md 不能超过 ${MAX_SKILL_BYTES / 1024} KB`);
    }
    const { meta, hasFrontmatter } = parseSkill(content);
    if (!hasFrontmatter) {
        throw new Error(
            '文件开头缺少 --- 包围的说明（需要 name 和 description）'
        );
    }
    const name = typeof meta.name === 'string' ? meta.name : '';
    if (!NAME_RE.test(name) || name.length > 64) {
        throw new Error('name 只能用小写字母、数字和短横线，例如 team-naming');
    }
    const description =
        typeof meta.description === 'string' ? meta.description : '';
    if (!description.trim()) throw new Error('缺少 description（用途说明）');
    return {
        name,
        description: description.slice(0, 500),
        databases: databasesOf(meta),
    };
}

function readSkillDir(dir, source, groupDatabases) {
    const file = path.join(dir, SKILL_FILE);
    if (!fs.existsSync(file)) return null;
    try {
        const content = fs.readFileSync(file, 'utf8');
        const meta = validateSkill(content);
        const files = fs
            .readdirSync(dir, { recursive: true, withFileTypes: true })
            .filter((e) => e.isFile())
            .map((e) =>
                path
                    .relative(dir, path.join(e.parentPath ?? e.path, e.name))
                    .replaceAll('\\', '/')
            )
            .filter((f) => f !== SKILL_FILE);
        return {
            ...meta,
            databases: meta.databases ?? groupDatabases ?? null,
            source,
            dir,
            files,
            mtime: fs.statSync(file).mtimeMs,
        };
    } catch (error) {
        return {
            name: path.basename(dir),
            description: '',
            databases: null,
            source,
            dir,
            files: [],
            error: String(error?.message ?? error),
        };
    }
}

function listBuiltin() {
    const root = builtinRoot();
    return Object.entries(BUILTIN_GROUPS).flatMap(([group, databases]) => {
        const groupDir = path.join(root, group);
        if (!fs.existsSync(groupDir)) return [];
        return fs
            .readdirSync(groupDir, { withFileTypes: true })
            .filter((e) => e.isDirectory())
            .map((e) =>
                readSkillDir(path.join(groupDir, e.name), 'builtin', databases)
            )
            .filter(Boolean);
    });
}

function listGlobal() {
    const root = globalRoot();
    if (!fs.existsSync(root)) return [];
    return fs
        .readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => readSkillDir(path.join(root, e.name), 'global', null))
        .filter(Boolean);
}

const publicSkill = (skill) => {
    const copy = { ...skill };
    delete copy.dir;
    delete copy.mtime;
    return copy;
};

function listSkills() {
    return {
        builtin: listBuiltin().map(publicSkill),
        global: listGlobal().map(publicSkill),
    };
}

function findSkill(source, name) {
    const list = source === 'builtin' ? listBuiltin() : listGlobal();
    return list.find((s) => s.name === name && !s.error) ?? null;
}

function readSkill(source, name) {
    const skill = findSkill(source, name);
    if (!skill) throw new Error(`找不到 Skill：${name}`);
    return {
        ...publicSkill(skill),
        content: fs.readFileSync(path.join(skill.dir, SKILL_FILE), 'utf8'),
    };
}

/** Saves a global skill; renaming moves the folder with its attachments. */
function saveGlobal({ content, originalName }) {
    const meta = validateSkill(String(content ?? ''));
    const root = globalRoot();
    const target = path.join(root, meta.name);
    if (originalName && originalName !== meta.name) {
        if (fs.existsSync(target)) {
            throw new Error(`本机已有同名 Skill：${meta.name}`);
        }
        const from = path.join(root, originalName);
        if (NAME_RE.test(originalName) && fs.existsSync(from)) {
            fs.renameSync(from, target);
        }
    }
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, SKILL_FILE), content);
    return listSkills();
}

function deleteGlobal(name) {
    if (!NAME_RE.test(String(name))) throw new Error('无效的 Skill 名称');
    fs.rmSync(path.join(globalRoot(), name), { recursive: true, force: true });
    return listSkills();
}

/** Minimal zip reader: stored and deflated entries, no encryption. */
function readZip(buffer) {
    let eocd = -1;
    for (
        let i = buffer.length - 22;
        i >= Math.max(0, buffer.length - 65557);
        i--
    ) {
        if (buffer.readUInt32LE(i) === 0x06054b50) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0) throw new Error('不是有效的 zip 文件');
    const count = buffer.readUInt16LE(eocd + 10);
    let offset = buffer.readUInt32LE(eocd + 16);
    const entries = [];
    for (let i = 0; i < count; i++) {
        if (buffer.readUInt32LE(offset) !== 0x02014b50) {
            throw new Error('zip 目录损坏');
        }
        const flags = buffer.readUInt16LE(offset + 8);
        const method = buffer.readUInt16LE(offset + 10);
        const compressed = buffer.readUInt32LE(offset + 20);
        const size = buffer.readUInt32LE(offset + 24);
        const nameLength = buffer.readUInt16LE(offset + 28);
        const extraLength = buffer.readUInt16LE(offset + 30);
        const commentLength = buffer.readUInt16LE(offset + 32);
        const local = buffer.readUInt32LE(offset + 42);
        const name = buffer
            .subarray(offset + 46, offset + 46 + nameLength)
            .toString(flags & 0x800 ? 'utf8' : 'latin1');
        offset += 46 + nameLength + extraLength + commentLength;
        if (name.endsWith('/')) continue;
        if (flags & 0x1) throw new Error('不支持加密的 zip');
        if (size > MAX_TOTAL_BYTES) throw new Error(`${name} 太大`);
        const dataStart =
            local +
            30 +
            buffer.readUInt16LE(local + 26) +
            buffer.readUInt16LE(local + 28);
        const raw = buffer.subarray(dataStart, dataStart + compressed);
        let data;
        if (method === 0) data = raw;
        else if (method === 8) {
            data = zlib.inflateRawSync(raw, { maxOutputLength: size + 1 });
        } else throw new Error(`不支持的压缩方式：${name}`);
        entries.push({ name: name.replaceAll('\\', '/'), data });
    }
    return entries;
}

const safeRelative = (rel) => {
    const normalized = path.posix.normalize(rel.replaceAll('\\', '/'));
    if (
        normalized.startsWith('../') ||
        normalized === '..' ||
        path.posix.isAbsolute(normalized) ||
        /^[A-Za-z]:/.test(normalized)
    ) {
        return null;
    }
    return normalized;
};

/** Turns a list of files into one skill: SKILL.md plus text attachments. */
function packageFromEntries(entries) {
    const isSkillFile = (p) => p.toUpperCase() === SKILL_FILE.toUpperCase();
    const skillEntries = entries.filter((e) =>
        isSkillFile(path.posix.basename(e.name))
    );
    if (skillEntries.length === 0) throw new Error('没有找到 SKILL.md');
    skillEntries.sort((a, b) => a.name.length - b.name.length);
    const prefix = path.posix.dirname(skillEntries[0].name);
    const base = prefix === '.' ? '' : `${prefix}/`;
    const files = [];
    const skipped = [];
    let total = 0;
    for (const entry of entries) {
        if (!entry.name.startsWith(base)) continue;
        const rel = safeRelative(entry.name.slice(base.length));
        if (!rel || isSkillFile(rel)) continue;
        if (rel.split('/').some((part) => part.startsWith('.'))) continue;
        if (!ATTACHMENT_EXTS.has(path.posix.extname(rel).toLowerCase())) {
            skipped.push(rel);
            continue;
        }
        total += entry.data.length;
        if (files.length >= MAX_FILES || total > MAX_TOTAL_BYTES) {
            throw new Error('附带的参考资料太多或太大（最多 50 个、共 2 MB）');
        }
        files.push({ path: rel, data: entry.data });
    }
    const content = skillEntries[0].data.toString('utf8');
    return { content, files, skipped };
}

function entriesFromFolder(dir) {
    const out = [];
    for (const e of fs.readdirSync(dir, {
        recursive: true,
        withFileTypes: true,
    })) {
        if (!e.isFile()) continue;
        const full = path.join(e.parentPath ?? e.path, e.name);
        const stat = fs.statSync(full);
        if (stat.size > MAX_TOTAL_BYTES) continue;
        out.push({
            name: path.relative(dir, full).replaceAll('\\', '/'),
            data: fs.readFileSync(full),
        });
        if (out.length > 500) throw new Error('文件夹里的文件太多');
    }
    return out;
}

const pendingImports = new Map();

/** Picks a folder, .md or .zip and returns a preview; nothing is saved yet. */
async function pickImport(window, kind) {
    const options =
        kind === 'folder'
            ? {
                  properties: ['openDirectory'],
                  title: '选择包含 SKILL.md 的文件夹',
              }
            : {
                  properties: ['openFile'],
                  title:
                      kind === 'zip'
                          ? '选择 Skill 压缩包'
                          : '选择 Markdown 文件',
                  filters:
                      kind === 'zip'
                          ? [
                                {
                                    name: 'Skill 压缩包',
                                    extensions: ['zip', 'skill'],
                                },
                            ]
                          : [
                                {
                                    name: 'Markdown',
                                    extensions: ['md', 'markdown'],
                                },
                            ],
              };
    const result = await dialog.showOpenDialog(window, options);
    if (result.canceled || !result.filePaths[0]) return null;
    const picked = result.filePaths[0];
    let pkg;
    if (kind === 'folder') pkg = packageFromEntries(entriesFromFolder(picked));
    else if (kind === 'zip') {
        if (fs.statSync(picked).size > 10 * MAX_TOTAL_BYTES) {
            throw new Error('压缩包太大');
        }
        pkg = packageFromEntries(readZip(fs.readFileSync(picked)));
    } else {
        if (fs.statSync(picked).size > MAX_SKILL_BYTES) {
            throw new Error(`文件不能超过 ${MAX_SKILL_BYTES / 1024} KB`);
        }
        pkg = {
            content: fs.readFileSync(picked, 'utf8'),
            files: [],
            skipped: [],
        };
    }
    return previewPackage(pkg, path.basename(picked));
}

/** Holds a package until the user confirms it and describes it for preview. */
function previewPackage(pkg, source, extra = {}) {
    let meta = null;
    let error = null;
    try {
        meta = validateSkill(pkg.content);
    } catch (e) {
        error = String(e?.message ?? e);
    }
    const token = randomUUID();
    pendingImports.set(token, pkg);
    return {
        ...extra,
        token,
        source,
        content: pkg.content,
        meta,
        error,
        files: pkg.files.map((f) => ({ path: f.path, size: f.data.length })),
        skipped: pkg.skipped,
        conflicts: meta
            ? [
                  ...(findSkill('builtin', meta.name) ? ['builtin'] : []),
                  ...(findSkill('global', meta.name) ? ['global'] : []),
              ]
            : [],
    };
}

/** Saves a previewed import to the global folder; content may be edited. */
function confirmImport({ token, content }) {
    const pkg = pendingImports.get(token);
    if (!pkg) throw new Error('导入已过期，请重新选择');
    pendingImports.delete(token);
    const text = typeof content === 'string' ? content : pkg.content;
    const meta = validateSkill(text);
    const target = path.join(globalRoot(), meta.name);
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, SKILL_FILE), text);
    for (const file of pkg.files) {
        const dest = path.join(target, ...file.path.split('/'));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, file.data);
    }
    return listSkills();
}

const cancelImport = (token) => pendingImports.delete(token);

const appliesTo = (skill, databaseType) =>
    !skill.databases || skill.databases.includes(databaseType);

/**
 * Builds the one skill folder the runtime loads: project skills override
 * global ones, which override built-ins. Returns the folder and a signature
 * that changes whenever the effective content does.
 */
function prepareEffectiveSkills({ databaseType, projectSkills, disabled }) {
    const off = new Set(Array.isArray(disabled) ? disabled : []);
    const chosen = new Map();
    for (const skill of [...listBuiltin(), ...listGlobal()]) {
        if (skill.error) continue;
        chosen.set(skill.name, { kind: 'dir', skill });
    }
    for (const raw of Array.isArray(projectSkills) ? projectSkills : []) {
        try {
            const content = String(raw?.content ?? '');
            const meta = validateSkill(content);
            chosen.set(meta.name, { kind: 'project', skill: meta, content });
        } catch {
            // Invalid project skills are reported in the settings page.
        }
    }
    const active = [...chosen.values()].filter(
        ({ skill }) => !off.has(skill.name) && appliesTo(skill, databaseType)
    );
    const hash = createHash('sha256');
    for (const item of active.sort((a, b) =>
        a.skill.name.localeCompare(b.skill.name)
    )) {
        hash.update(item.skill.name);
        hash.update(
            item.kind === 'project'
                ? item.content
                : `${item.skill.dir}:${item.skill.mtime}:${item.skill.files.join(',')}`
        );
    }
    const signature = hash.digest('hex').slice(0, 16);
    const root = effectiveRoot();
    const dir = path.join(root, signature);
    if (!fs.existsSync(dir)) {
        const staging = `${dir}.tmp-${process.pid}`;
        fs.rmSync(staging, { recursive: true, force: true });
        fs.mkdirSync(staging, { recursive: true });
        for (const item of active) {
            const dest = path.join(staging, item.skill.name);
            if (item.kind === 'project') {
                fs.mkdirSync(dest, { recursive: true });
                fs.writeFileSync(path.join(dest, SKILL_FILE), item.content);
            } else {
                fs.cpSync(item.skill.dir, dest, { recursive: true });
            }
        }
        fs.renameSync(staging, dir);
    }
    for (const old of fs.readdirSync(root)) {
        if (old === signature) continue;
        fs.rm(path.join(root, old), { recursive: true, force: true }, () => {});
    }
    return { dir, signature, names: active.map((a) => a.skill.name) };
}

module.exports = {
    listSkills,
    readSkill,
    saveGlobal,
    deleteGlobal,
    pickImport,
    previewPackage,
    confirmImport,
    cancelImport,
    prepareEffectiveSkills,
    validateSkill,
    parseSkill,
    readZip,
    packageFromEntries,
    safeRelative,
    NAME_RE,
    MAX_FILES,
    MAX_TOTAL_BYTES,
};
