// 命令行执行的查询记录，按项目存在本机数据目录（不进 .dbm），界面的“执行历史”里合并显示。
// 只记连接、语句、耗时、行数和报错，不记结果数据。
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const MAX_ENTRIES = 500;
const MAX_PROJECTS = 50;
const MAX_SQL = 20000;
const PROJECT_ID = /^[\w.:-]{1,120}$/;

const storeFile = () =>
    path.join(app.getPath('userData'), 'cli-query-history.json');

function projectKey(projectId) {
    const id = String(projectId ?? '');
    if (!PROJECT_ID.test(id)) throw new Error('项目标识无效');
    return id;
}

function readStore() {
    try {
        const data = JSON.parse(fs.readFileSync(storeFile(), 'utf8'));
        return data?.projects && typeof data.projects === 'object'
            ? data.projects
            : {};
    } catch {
        return {};
    }
}

// 先写临时文件再改名，界面读的时候不会读到写了一半的内容。
function writeStore(projects) {
    const file = storeFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const part = `${file}.${process.pid}.part`;
    fs.writeFileSync(part, JSON.stringify({ version: 1, projects }));
    fs.renameSync(part, file);
}

const latest = (list) => (Array.isArray(list) && list[0]?.at) || 0;

function addCliHistory(projectId, entry) {
    const key = projectKey(projectId);
    const projects = readStore();
    const item = {
        id: randomUUID(),
        sql: String(entry.sql ?? '')
            .trim()
            .slice(0, MAX_SQL),
        connectionId: entry.connectionId,
        connectionName: entry.connectionName,
        ...(entry.database ? { database: entry.database } : {}),
        at: Date.now(),
        ms: entry.ms ?? 0,
        ok: !!entry.ok,
        ...(entry.rows === undefined ? {} : { rows: entry.rows }),
        ...(entry.error ? { error: String(entry.error).slice(0, 500) } : {}),
        ...(entry.file ? { file: entry.file } : {}),
        source: 'cli',
    };
    projects[key] = [item, ...(projects[key] ?? [])].slice(0, MAX_ENTRIES);
    const keep = Object.entries(projects)
        .sort((a, b) => latest(b[1]) - latest(a[1]))
        .slice(0, MAX_PROJECTS);
    writeStore(Object.fromEntries(keep));
}

const listCliHistory = (projectId) => readStore()[projectKey(projectId)] ?? [];

function removeCliHistory(projectId, id) {
    const key = projectKey(projectId);
    const projects = readStore();
    if (!projects[key]) return;
    projects[key] = projects[key].filter((e) => e.id !== id);
    writeStore(projects);
}

function clearCliHistory(projectId) {
    const key = projectKey(projectId);
    const projects = readStore();
    if (!projects[key]) return;
    delete projects[key];
    writeStore(projects);
}

function registerCliHistoryIpc(ipcMain, guardInternal) {
    const handle = (channel, fn) =>
        ipcMain.handle(channel, (event, ...args) => {
            guardInternal(event);
            return fn(...args);
        });
    handle('cli-history:list', listCliHistory);
    handle('cli-history:remove', removeCliHistory);
    handle('cli-history:clear', clearCliHistory);
}

module.exports = {
    addCliHistory,
    listCliHistory,
    removeCliHistory,
    clearCliHistory,
    registerCliHistoryIpc,
};
