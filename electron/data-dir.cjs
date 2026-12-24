// 本机数据目录：桌面版是 Electron 的 userData；服务器版命令行没有 Electron，启动时指定（~/.config/dbdraft）。
const fs = require('node:fs');

let override = null;

function dataDir() {
    if (override) return override;
    const { app } = require('electron');
    return app.getPath('userData');
}

/** 服务器版启动时调用；目录只有本用户能进。 */
function setDataDir(dir) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') fs.chmodSync(dir, 0o700);
    override = dir;
}

module.exports = { dataDir, setDataDir };
