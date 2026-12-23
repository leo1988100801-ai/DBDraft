// 执行日志：本机记录每次执行（界面、AI、命令行、MCP）的时间、项目、连接、语句、发起方、耗时、
// 影响行数和事务状态，不记结果数据。按天一个文件（每行一条 JSON），追加写，界面和命令行进程都能写；
// 保留 90 天。
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const KEEP_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_SQL = 20000;
const MAX_ERROR = 500;
const MAX_NAME = 200;
const MAX_LIST = 500;
const FILE = /^(\d{4})-(\d{2})-(\d{2})\.jsonl$/;

const SOURCES = new Set(['user', 'ai', 'cli', 'mcp']);
const ACTIONS = new Set([
    'query',
    'explain',
    'analyze',
    'write',
    'sync',
    'edit',
    'export',
    'import',
    'commit',
    'rollback',
]);
const TX_STATES = new Set(['auto', 'open', 'committed', 'rolledBack']);

// 测试时用环境变量指定目录；平时在本机数据目录下。
function logDir() {
    if (process.env.DBDRAFT_EXEC_LOG_DIR)
        return process.env.DBDRAFT_EXEC_LOG_DIR;
    const { app } = require('electron');
    return path.join(app.getPath('userData'), 'exec-log');
}

const pad = (n) => String(n).padStart(2, '0');
const dayOf = (ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const text = (value, max) =>
    typeof value === 'string' && value ? value.slice(0, max) : undefined;
const count = (value) =>
    Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;

const CONTEXT_KEYS = [
    'projectId',
    'projectName',
    'connectionId',
    'connectionName',
    'env',
    'database',
];

function pick(raw, keys) {
    const out = {};
    for (const key of keys) {
        const value = text(raw?.[key], MAX_NAME);
        if (value) out[key] = value;
    }
    return out;
}

/** 界面传来的项目和环境，加上请求里连接的标识、名称和数据库。 */
function logContext(raw, connection) {
    return pick(
        {
            ...pick(raw, ['projectId', 'projectName', 'env']),
            connectionId: connection?.ref?.id,
            connectionName: connection?.name,
            database: connection?.database,
        },
        CONTEXT_KEYS
    );
}

function clean(entry) {
    const tx =
        entry.tx && TX_STATES.has(entry.tx.state)
            ? {
                  state: entry.tx.state,
                  ...(text(entry.tx.id, 80) ? { id: entry.tx.id } : {}),
              }
            : undefined;
    const out = {
        id: randomUUID(),
        at: count(entry.at) ?? Date.now(),
        source: SOURCES.has(entry.source) ? entry.source : 'user',
        action: ACTIONS.has(entry.action) ? entry.action : 'query',
        ...pick(entry, CONTEXT_KEYS),
        databaseType: text(entry.databaseType, 40),
        sql: text(String(entry.sql ?? '').trim(), MAX_SQL),
        ms: count(entry.ms),
        ok: entry.ok !== false,
        rows: count(entry.rows),
        returned: count(entry.returned),
        error: text(entry.error, MAX_ERROR),
        reason: text(entry.reason, MAX_NAME),
        file: text(entry.file, 1000),
        tx,
    };
    for (const key of Object.keys(out)) {
        if (out[key] === undefined) delete out[key];
    }
    return out;
}

/** 追加一条记录；写日志失败不影响执行本身。 */
function appendLog(entry) {
    try {
        const item = clean(entry);
        const dir = logDir();
        fs.mkdirSync(dir, { recursive: true });
        fs.appendFileSync(
            path.join(dir, `${dayOf(item.at)}.jsonl`),
            `${JSON.stringify(item)}\n`
        );
        return item;
    } catch {
        return null;
    }
}

const fileTime = (name) => {
    const m = FILE.exec(name);
    return m
        ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime()
        : NaN;
};

function logFiles() {
    try {
        return fs
            .readdirSync(logDir())
            .filter((name) => FILE.test(name))
            .sort()
            .reverse();
    } catch {
        return [];
    }
}

/** 删掉 90 天以前的日志文件。 */
function pruneLog(now = Date.now()) {
    const cutoff = new Date(now - KEEP_DAYS * DAY_MS);
    cutoff.setHours(0, 0, 0, 0);
    for (const name of logFiles()) {
        if (fileTime(name) < cutoff.getTime()) {
            try {
                fs.unlinkSync(path.join(logDir(), name));
            } catch {
                // 忽略
            }
        }
    }
}

function readFileEntries(name) {
    let content;
    try {
        content = fs.readFileSync(path.join(logDir(), name), 'utf8');
    } catch {
        return [];
    }
    const out = [];
    for (const line of content.split('\n')) {
        if (!line.trim()) continue;
        try {
            const item = JSON.parse(line);
            if (item && typeof item.at === 'number') out.push(item);
        } catch {
            // 写到一半的行跳过
        }
    }
    return out.reverse();
}

const ENDS = new Set(['committed', 'rolledBack']);

/**
 * 按时间倒序读日志。before 为上一页最后一条的时间；筛选条件：项目、连接、发起方、语句里的文字。
 * 事务里的语句按之后的提交、回滚记录给出最终状态（还没结束的为 open）。
 */
function listLog({
    before,
    limit = 200,
    projectId,
    connectionId,
    source,
    search,
} = {}) {
    const max = Math.min(Math.max(1, Number(limit) || 200), MAX_LIST);
    const ended = new Map();
    const projects = new Map();
    const connections = new Map();
    const entries = [];
    let more = false;
    const needle =
        typeof search === 'string' ? search.trim().toLowerCase() : '';
    for (const name of logFiles()) {
        for (const item of readFileEntries(name)) {
            if (
                item.tx?.id &&
                ENDS.has(item.tx.state) &&
                !ended.has(item.tx.id)
            ) {
                ended.set(item.tx.id, item.tx.state);
            }
            // 从新到旧读，名称取最近一次的。
            if (item.projectId && !projects.has(item.projectId)) {
                projects.set(
                    item.projectId,
                    item.projectName ?? item.projectId
                );
            }
            if (
                item.connectionId &&
                (!projectId || item.projectId === projectId) &&
                !connections.has(item.connectionId)
            ) {
                connections.set(item.connectionId, {
                    name: item.connectionName ?? item.connectionId,
                    projectName: item.projectName,
                });
            }
            // 含同一毫秒的记录，由界面按 id 去重，翻页时不漏。
            if (before !== undefined && item.at > before) continue;
            if (projectId && item.projectId !== projectId) continue;
            if (connectionId && item.connectionId !== connectionId) continue;
            if (source && item.source !== source) continue;
            if (
                needle &&
                !String(item.sql ?? '')
                    .toLowerCase()
                    .includes(needle)
            ) {
                continue;
            }
            if (entries.length >= max) {
                more = true;
                continue;
            }
            entries.push(item);
        }
    }
    return {
        entries: entries.map((item) =>
            item.tx?.state === 'open' && ended.has(item.tx.id)
                ? { ...item, tx: { ...item.tx, state: ended.get(item.tx.id) } }
                : item
        ),
        more,
        projects: [...projects].map(([id, name]) => ({ id, name })),
        connections: [...connections].map(([id, c]) => ({ id, ...c })),
    };
}

function registerExecLogIpc(ipcMain, guardInternal) {
    ipcMain.handle('exec-log:list', (event, request) => {
        guardInternal(event);
        return listLog({
            before: count(request?.before),
            limit: request?.limit,
            projectId: text(request?.projectId, MAX_NAME),
            connectionId: text(request?.connectionId, MAX_NAME),
            source: SOURCES.has(request?.source) ? request.source : undefined,
            search: text(request?.search, 200),
        });
    });
}

module.exports = {
    appendLog,
    listLog,
    pruneLog,
    logContext,
    registerExecLogIpc,
    KEEP_DAYS,
};
