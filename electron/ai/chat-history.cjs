// Conversation history, kept per project on this computer only (never in
// the .dbm file): userData/ai/chats/<projectId>/<chatId>.json plus an
// index.json with the list shown in the history menu.
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_CHAT_BYTES = 40 * 1024 * 1024;
const MAX_TITLE = 80;

const checkId = (id, label) => {
    const value = String(id ?? '');
    if (!ID.test(value)) throw new Error(`${label}不合法`);
    return value;
};

const projectDir = (projectId) =>
    path.join(
        app.getPath('userData'),
        'ai',
        'chats',
        checkId(projectId, '项目标识')
    );

const writeAtomic = (file, text) => {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
};

function readIndex(dir) {
    try {
        const list = JSON.parse(
            fs.readFileSync(path.join(dir, 'index.json'), 'utf8')
        );
        return Array.isArray(list) ? list.filter((e) => ID.test(e?.id)) : [];
    } catch {
        return [];
    }
}

function list(projectId) {
    return readIndex(projectDir(projectId)).sort(
        (a, b) => b.updatedAt - a.updatedAt
    );
}

function read(projectId, chatId) {
    const file = path.join(
        projectDir(projectId),
        `${checkId(chatId, '对话标识')}.json`
    );
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function save(projectId, chat) {
    const dir = projectDir(projectId);
    const id = checkId(chat?.id, '对话标识');
    const text = JSON.stringify(chat);
    if (text.length > MAX_CHAT_BYTES) {
        throw new Error('对话记录过大，未保存');
    }
    fs.mkdirSync(dir, { recursive: true });
    writeAtomic(path.join(dir, `${id}.json`), text);
    const entry = {
        id,
        title: String(chat.title ?? '').slice(0, MAX_TITLE) || '未命名对话',
        createdAt: Number(chat.createdAt) || Date.now(),
        updatedAt: Number(chat.updatedAt) || Date.now(),
        messages: Array.isArray(chat.items)
            ? chat.items.filter((item) => item?.kind === 'user').length
            : 0,
    };
    const index = readIndex(dir).filter((e) => e.id !== id);
    writeAtomic(
        path.join(dir, 'index.json'),
        JSON.stringify([...index, entry])
    );
    return entry;
}

function remove(projectId, chatId) {
    const dir = projectDir(projectId);
    const id = checkId(chatId, '对话标识');
    if (!fs.existsSync(dir)) return [];
    fs.rmSync(path.join(dir, `${id}.json`), { force: true });
    writeAtomic(
        path.join(dir, 'index.json'),
        JSON.stringify(readIndex(dir).filter((e) => e.id !== id))
    );
    return list(projectId);
}

module.exports = { list, read, save, remove };
