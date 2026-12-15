// 查询标签的 SQL 文件：打开、保存、另存为。文件按 UTF-8 读写，原来带 BOM 的保存时保留。
const fs = require('node:fs');
const path = require('node:path');
const { writeAtomic } = require('./projects.cjs');

const MAX_BYTES = 10 * 1024 * 1024;
const BOM = '\uFEFF';
const filters = [
    { name: 'SQL 文件', extensions: ['sql'] },
    { name: '所有文件', extensions: ['*'] },
];

// 不经对话框直接写入的文件只能是 .sql，或本次运行里用对话框打开、保存过的文件。
const chosen = new Set();
const keyOf = (filePath) => path.resolve(filePath).toLowerCase();
const remember = (filePath) => chosen.add(keyOf(filePath));
const writable = (filePath) =>
    path.extname(filePath).toLowerCase() === '.sql' ||
    chosen.has(keyOf(filePath));

const fileInfo = (filePath) => ({
    path: path.resolve(filePath),
    name: path.basename(filePath),
});

function readSqlFile(filePath) {
    const size = fs.statSync(filePath).size;
    if (size > MAX_BYTES) {
        throw new Error(
            `文件有 ${(size / 1024 / 1024).toFixed(1)} MB，超过 10 MB，不在查询标签里打开`
        );
    }
    const text = fs.readFileSync(filePath, 'utf8');
    if (text.includes('\0')) throw new Error('这不是文本文件');
    const bom = text.startsWith(BOM);
    return { content: bom ? text.slice(1) : text, bom };
}

const safeName = (name) =>
    String(name || '查询')
        .replace(/[\\/:*?"<>|]/g, '_')
        .slice(0, 80) || '查询';

// 测试时系统对话框没法自动操作：DBDRAFT_TEST_SQL_DIALOG 指向一个目录，
// 下一次打开、保存对话框的结果分别取自其中的 open.txt、save.txt（用后删除，没有时当作取消）。
function testDialog(dir) {
    const take = (name) => {
        const file = path.join(dir, `${name}.txt`);
        if (!fs.existsSync(file)) return null;
        const answer = fs.readFileSync(file, 'utf8').trim();
        fs.rmSync(file, { force: true });
        return answer || null;
    };
    return {
        showOpenDialog: async () => {
            const filePath = take('open');
            return filePath
                ? { canceled: false, filePaths: [filePath] }
                : { canceled: true, filePaths: [] };
        },
        showSaveDialog: async () => {
            const filePath = take('save');
            return filePath
                ? { canceled: false, filePath }
                : { canceled: true };
        },
    };
}

function registerSqlFileIpc(ipcMain, guard, deps) {
    const { app, BrowserWindow } = deps;
    const dialog = process.env.DBDRAFT_TEST_SQL_DIALOG
        ? testDialog(process.env.DBDRAFT_TEST_SQL_DIALOG)
        : deps.dialog;
    const handle = (channel, fn) =>
        ipcMain.handle(channel, (event, ...args) => {
            guard(event);
            return fn(event, ...args);
        });

    handle('sql-file:open', async (event) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        const result = await dialog.showOpenDialog(win, {
            title: '打开 SQL 文件',
            filters,
            properties: ['openFile'],
        });
        const filePath = result.canceled ? null : result.filePaths[0];
        if (!filePath) return null;
        const file = readSqlFile(filePath);
        remember(filePath);
        return { ...fileInfo(filePath), ...file };
    });

    handle('sql-file:save', async (event, request) => {
        const content = request?.content;
        if (typeof content !== 'string') throw new Error('无效的文件内容');
        let target =
            typeof request?.path === 'string' && request.path.trim()
                ? path.resolve(request.path)
                : null;
        const exists = !!target && fs.existsSync(path.dirname(target));
        if (!target || request?.saveAs || !exists || !writable(target)) {
            const win = BrowserWindow.fromWebContents(event.sender);
            const result = await dialog.showSaveDialog(win, {
                title: request?.saveAs ? 'SQL 另存为' : '保存 SQL 文件',
                defaultPath:
                    target && exists
                        ? target
                        : path.join(
                              app.getPath('documents'),
                              `${safeName(request?.suggestedName)}.sql`
                          ),
                filters,
                properties: ['createDirectory', 'showOverwriteConfirmation'],
            });
            if (result.canceled || !result.filePath) return null;
            target = path.extname(result.filePath)
                ? result.filePath
                : `${result.filePath}.sql`;
        }
        const bom =
            !!request?.bom &&
            typeof request?.path === 'string' &&
            keyOf(request.path) === keyOf(target);
        writeAtomic(target, bom ? BOM + content : content);
        remember(target);
        return {
            ...fileInfo(target),
            bom,
            savedAt: new Date().toISOString(),
        };
    });
}

module.exports = { registerSqlFileIpc, readSqlFile, MAX_BYTES };
