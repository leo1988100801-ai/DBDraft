const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const skills = require('./skills.cjs');

/**
 * Skill market: plain-text skill packages listed by JSON indexes. Nothing
 * here runs third-party code; packages go through the same preview and
 * validation as a manual import.
 */

const OFFICIAL_URL =
    'https://raw.githubusercontent.com/leo1988100801-ai/DBDraft/main/market/index.json';
const FETCH_TIMEOUT_MS = 15000;
const MAX_INDEX_BYTES = 2 * 1024 * 1024;
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_SOURCES = 20;
const SHA256_RE = /^[a-f0-9]{64}$/;

/** Development reads the index in the working tree, before it is pushed. */
const officialUrl = () =>
    app.isPackaged
        ? OFFICIAL_URL
        : (process.env.DBDRAFT_SKILL_MARKET ??
          path.join(__dirname, '..', 'market', 'index.json'));

const stateFile = () =>
    path.join(app.getPath('userData'), 'ai', 'skill-market.json');

function readState() {
    try {
        const raw = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
        return {
            sources: Array.isArray(raw?.sources)
                ? raw.sources.filter((s) => typeof s === 'string')
                : [],
            installed:
                raw?.installed && typeof raw.installed === 'object'
                    ? raw.installed
                    : {},
        };
    } catch {
        return { sources: [], installed: {} };
    }
}

function writeState(state) {
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
    fs.writeFileSync(stateFile(), JSON.stringify(state, null, 2));
}

const isHttp = (url) => /^https?:\/\//i.test(url);

function normalizeSource(input) {
    const url = String(input ?? '').trim();
    if (isHttp(url)) {
        let parsed;
        try {
            parsed = new URL(url);
        } catch {
            throw new Error('地址格式不正确');
        }
        if (parsed.username || parsed.password) {
            throw new Error('地址里不能带账号或密码');
        }
        parsed.hash = '';
        return parsed.toString();
    }
    if (path.isAbsolute(url) && url.toLowerCase().endsWith('.json')) {
        if (!fs.existsSync(url)) throw new Error(`找不到文件：${url}`);
        return url;
    }
    throw new Error('请填写 http(s) 地址，或本机 index.json 的完整路径');
}

const cache = new Map();

async function readBytes(url, maxBytes) {
    if (!isHttp(url)) {
        const stat = fs.statSync(url);
        if (stat.size > maxBytes) throw new Error('文件太大');
        return fs.readFileSync(url);
    }
    const response = await fetch(url, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        redirect: 'follow',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const length = Number(response.headers.get('content-length') ?? 0);
    if (length > maxBytes) throw new Error('文件太大');
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw new Error('文件太大');
    return buffer;
}

const text = (value, max) =>
    typeof value === 'string' ? value.trim().slice(0, max) : '';

/** Validates index format 1 and drops entries that do not follow it. */
function parseIndex(value) {
    if (value?.format !== 1 || !Array.isArray(value.skills)) {
        throw new Error('不是 DBDraft Skill 索引（需要 format: 1 和 skills）');
    }
    const seen = new Set();
    const entries = [];
    for (const raw of value.skills) {
        const name = text(raw?.name, 64);
        if (!skills.NAME_RE.test(name) || seen.has(name)) continue;
        const files = Array.isArray(raw.files) ? raw.files : [];
        const valid = files
            .map((f) => ({
                path: skills.safeRelative(String(f?.path ?? '')),
                size: Number(f?.size),
                sha256: String(f?.sha256 ?? '').toLowerCase(),
            }))
            .filter(
                (f) =>
                    f.path &&
                    Number.isInteger(f.size) &&
                    f.size >= 0 &&
                    SHA256_RE.test(f.sha256)
            );
        if (
            valid.length !== files.length ||
            !valid.some((f) => f.path === 'SKILL.md') ||
            valid.length > skills.MAX_FILES + 1 ||
            valid.reduce((n, f) => n + f.size, 0) > skills.MAX_TOTAL_BYTES
        ) {
            continue;
        }
        seen.add(name);
        entries.push({
            name,
            title: text(raw.title, 100) || name,
            description: text(raw.description, 500),
            databases: Array.isArray(raw.databases)
                ? raw.databases.filter((d) => typeof d === 'string')
                : null,
            version: text(raw.version, 40) || '0.0.0',
            author: text(raw.author, 100),
            tags: Array.isArray(raw.tags)
                ? raw.tags
                      .filter((t) => typeof t === 'string')
                      .map((t) => t.slice(0, 30))
                      .slice(0, 10)
                : [],
            files: valid,
        });
    }
    return {
        title: text(value.title, 100),
        description: text(value.description, 500),
        skills: entries,
    };
}

async function fetchIndex(url, refresh) {
    const hit = cache.get(url);
    if (hit?.index && !refresh && Date.now() - hit.at < CACHE_TTL_MS) {
        return hit.index;
    }
    try {
        const bytes = await readBytes(url, MAX_INDEX_BYTES);
        const index = parseIndex(JSON.parse(bytes.toString('utf8')));
        cache.set(url, { index, at: Date.now() });
        return index;
    } catch (error) {
        const message =
            error?.name === 'TimeoutError'
                ? '连接超时'
                : String(error?.message ?? error);
        cache.set(url, { error: message, at: Date.now() });
        throw new Error(message);
    }
}

function sources() {
    const official = officialUrl();
    return [
        { url: official, official: true },
        ...readState()
            .sources.filter((u) => u !== official)
            .map((url) => ({ url, official: false })),
    ].map((s) => {
        const hit = cache.get(s.url);
        return {
            ...s,
            displayUrl: s.official ? OFFICIAL_URL : s.url,
            title: hit?.index?.title || (s.official ? 'DBDraft 官方源' : s.url),
            error: hit?.error,
        };
    });
}

function addSource(input) {
    const url = normalizeSource(input);
    const state = readState();
    if (url === officialUrl() || state.sources.includes(url)) {
        throw new Error('这个来源已经添加过了');
    }
    if (state.sources.length >= MAX_SOURCES) {
        throw new Error(`最多添加 ${MAX_SOURCES} 个来源`);
    }
    state.sources.push(url);
    writeState(state);
    return sources();
}

function removeSource(url) {
    const state = readState();
    state.sources = state.sources.filter((u) => u !== url);
    writeState(state);
    cache.delete(url);
    return sources();
}

const matches = (entry, query) => {
    const words = String(query ?? '')
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);
    if (!words.length) return true;
    const haystack = [
        entry.name,
        entry.title,
        entry.description,
        entry.author,
        ...entry.tags,
    ]
        .join(' ')
        .toLowerCase();
    return words.every((w) => haystack.includes(w));
};

/** Lists matching skills from one source or all, with install status. */
async function search({ query, source, refresh } = {}) {
    const all = sources();
    const chosen = source ? all.filter((s) => s.url === source) : all;
    const { installed } = readState();
    const globalNames = new Set(skills.listSkills().global.map((s) => s.name));
    const results = await Promise.all(
        chosen.map(async (s) => {
            try {
                const index = await fetchIndex(s.url, refresh);
                return { source: s, index };
            } catch (error) {
                return { source: s, error: String(error?.message ?? error) };
            }
        })
    );
    const items = [];
    for (const { source: s, index } of results) {
        if (!index) continue;
        for (const entry of index.skills) {
            if (!matches(entry, query)) continue;
            const record = installed[entry.name];
            const hasGlobal = globalNames.has(entry.name);
            items.push({
                source: s.url,
                sourceTitle: index.title || s.title,
                official: s.official,
                name: entry.name,
                title: entry.title,
                description: entry.description,
                databases: entry.databases,
                version: entry.version,
                author: entry.author,
                tags: entry.tags,
                files: entry.files.length,
                installedVersion:
                    hasGlobal && record?.source === s.url
                        ? record.version
                        : undefined,
                globalConflict:
                    hasGlobal && record?.source !== s.url ? true : undefined,
            });
        }
    }
    return { sources: sources(), skills: items };
}

async function findEntry(source, name) {
    if (!sources().some((s) => s.url === source)) {
        throw new Error('未添加的来源');
    }
    const index = await fetchIndex(source);
    const entry = index.skills.find((e) => e.name === name);
    if (!entry) throw new Error(`来源里没有 Skill：${name}`);
    return { index, entry };
}

const fileUrl = (source, name, rel) =>
    isHttp(source)
        ? new URL(
              `skills/${name}/${rel.split('/').map(encodeURIComponent).join('/')}`,
              source
          ).toString()
        : path.join(path.dirname(source), 'skills', name, ...rel.split('/'));

async function download(source, entry, file) {
    const tampered = new Error(
        `${file.path} 与来源索引登记的不一致，内容可能已被修改，已停止安装`
    );
    const data = await readBytes(
        fileUrl(source, entry.name, file.path),
        Math.max(file.size, 1)
    ).catch((error) => {
        throw error?.message === '文件太大' ? tampered : error;
    });
    const sha = createHash('sha256').update(data).digest('hex');
    if (data.length !== file.size || sha !== file.sha256) throw tampered;
    return { name: file.path, data };
}

async function readContent(source, name) {
    const { entry } = await findEntry(source, name);
    const file = entry.files.find((f) => f.path === 'SKILL.md');
    return (await download(source, entry, file)).data.toString('utf8');
}

const origins = new Map();

/** Downloads and verifies a package, then returns the usual import preview. */
async function prepareInstall(source, name) {
    const { index, entry } = await findEntry(source, name);
    const entries = [];
    for (const file of entry.files) {
        entries.push(await download(source, entry, file));
    }
    const pkg = skills.packageFromEntries(entries);
    const sourceTitle =
        index.title || (source === officialUrl() ? 'DBDraft 官方源' : source);
    const preview = skills.previewPackage(
        pkg,
        `${sourceTitle} · ${entry.title}`,
        {
            market: {
                source,
                sourceTitle,
                version: entry.version,
                official: source === officialUrl(),
            },
        }
    );
    origins.set(preview.token, {
        source,
        version: entry.version,
        content: pkg.content,
    });
    return preview;
}

function confirmInstall({ token, content }) {
    const origin = origins.get(token);
    const text = typeof content === 'string' ? content : origin?.content;
    const list = skills.confirmImport({ token, content: text });
    origins.delete(token);
    if (origin) {
        const state = readState();
        state.installed[skills.validateSkill(text).name] = {
            source: origin.source,
            version: origin.version,
        };
        writeState(state);
    }
    return list;
}

function cancelInstall(token) {
    origins.delete(token);
    return skills.cancelImport(token);
}

function forget(name) {
    const state = readState();
    if (!state.installed[name]) return;
    delete state.installed[name];
    writeState(state);
}

module.exports = {
    sources,
    addSource,
    removeSource,
    search,
    readContent,
    prepareInstall,
    confirmInstall,
    cancelInstall,
    forget,
};
