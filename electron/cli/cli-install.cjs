// 安装命令行工具：Windows 把 resources\cli 加进当前用户的 PATH；
// macOS 在 /usr/local/bin、Linux 在 ~/.local/bin 建 dbdraft 链接，指向 resources/cli/dbdraft。
const { app } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { pathHas, addToPath, removeFromPath } = require('./path-list.cjs');

const cliDir = () => path.join(process.resourcesPath, 'cli');
const launcher = () =>
    path.join(
        cliDir(),
        process.platform === 'win32' ? 'dbdraft.cmd' : 'dbdraft'
    );

// 测试时用 DBDRAFT_TEST_PATH_KEY 换成别的注册表位置，不改真实的用户 PATH。
const regKey = () => process.env.DBDRAFT_TEST_PATH_KEY || 'Environment';

function unsupportedReason() {
    if (!app.isPackaged) return '开发模式下不能安装命令行工具，请用安装版';
    if (process.platform === 'win32' && process.env.PORTABLE_EXECUTABLE_DIR) {
        return '便携版每次运行的位置会变，不能安装命令行工具，请用安装版';
    }
    if (process.platform === 'linux' && process.env.APPIMAGE) {
        return 'AppImage 每次运行的位置会变，不能安装命令行工具，请用 deb 安装包';
    }
    if (process.platform === 'darwin' && cliDir().startsWith('/Volumes/')) {
        return '请先把 DBDraft 拖到“应用程序”文件夹，再安装命令行工具';
    }
    if (!fs.existsSync(launcher())) {
        return '安装目录里缺少命令行启动脚本，请重新安装 DBDraft';
    }
    return null;
}

// 读写注册表时值和路径都经环境变量传给 PowerShell，避免引号和中文路径出问题。
function powershell(script, env = {}) {
    return new Promise((resolve, reject) => {
        execFile(
            'powershell.exe',
            [
                '-NoProfile',
                '-NonInteractive',
                '-ExecutionPolicy',
                'Bypass',
                '-Command',
                `$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`,
            ],
            {
                env: { ...process.env, ...env },
                windowsHide: true,
                encoding: 'utf8',
                timeout: 30000,
            },
            (error, stdout, stderr) => {
                if (error) {
                    reject(new Error(String(stderr || error.message).trim()));
                } else {
                    resolve(stdout);
                }
            }
        );
    });
}

const OPEN_KEY =
    '$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($env:DBDRAFT_REG_KEY);';

async function readUserPath() {
    const out = await powershell(
        `${OPEN_KEY} $has = $k.GetValueNames() -contains 'Path'; ` +
            `$v = $k.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames); ` +
            `$kind = if ($has) { $k.GetValueKind('Path').ToString() } else { 'None' }; ` +
            `@{ value = [string]$v; kind = $kind } | ConvertTo-Json -Compress`,
        { DBDRAFT_REG_KEY: regKey() }
    );
    return JSON.parse(out.trim());
}

// 保留原来的值类型（通常是 REG_EXPAND_SZ，条目里的 %变量% 才能生效）；通知资源管理器等程序 PATH 变了。
async function writeUserPath(value, kind) {
    const broadcast = regKey() === 'Environment' ? '1' : '';
    await powershell(
        `${OPEN_KEY} if ($env:DBDRAFT_REG_VALUE) { ` +
            `$k.SetValue('Path', $env:DBDRAFT_REG_VALUE, [Enum]::Parse([Microsoft.Win32.RegistryValueKind], $env:DBDRAFT_REG_KIND)) ` +
            `} else { $k.DeleteValue('Path', $false) }; ` +
            `if ($env:DBDRAFT_BROADCAST) { ` +
            `[Environment]::SetEnvironmentVariable('DBDRAFT_PATH_REFRESH', '1', 'User'); ` +
            `[Environment]::SetEnvironmentVariable('DBDRAFT_PATH_REFRESH', $null, 'User') }`,
        {
            DBDRAFT_REG_KEY: regKey(),
            DBDRAFT_REG_VALUE: value,
            DBDRAFT_REG_KIND: kind === 'String' ? 'String' : 'ExpandString',
            DBDRAFT_BROADCAST: broadcast,
        }
    );
}

const linkPath = () =>
    process.platform === 'darwin'
        ? '/usr/local/bin/dbdraft'
        : path.join(os.homedir(), '.local', 'bin', 'dbdraft');

function readLink(file) {
    try {
        const stat = fs.lstatSync(file);
        if (!stat.isSymbolicLink()) return { exists: true, target: null };
        return { exists: true, target: fs.readlinkSync(file) };
    } catch {
        return { exists: false, target: null };
    }
}

const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// /usr/local/bin 通常要管理员权限：普通方式失败时由系统弹窗要密码。
function asAdmin(command) {
    const script = `do shell script "${command.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}" with administrator privileges`;
    return new Promise((resolve, reject) => {
        execFile('osascript', ['-e', script], (error, _stdout, stderr) => {
            if (!error) return resolve();
            reject(
                new Error(
                    /User canceled|-128/.test(String(stderr))
                        ? '已取消'
                        : String(stderr || error.message).trim()
                )
            );
        });
    });
}

async function runPrivileged(fn, command) {
    try {
        fn();
    } catch (error) {
        if (
            process.platform === 'darwin' &&
            ['EACCES', 'EPERM'].includes(error?.code)
        ) {
            await asAdmin(command);
            return;
        }
        throw error;
    }
}

const NOTE_WIN =
    '新开的终端里可以直接用 dbdraft；Cursor、VS Code 等需要完全退出后重新打开，其中的终端才能用。';

function linuxNote() {
    const dir = path.dirname(linkPath());
    const inPath = String(process.env.PATH ?? '')
        .split(':')
        .some((p) => p.replace(/\/+$/, '') === dir);
    return inPath
        ? '新开的终端里可以直接用 dbdraft。'
        : `${dir} 不在 PATH 里，请把它加入 PATH（如在 ~/.profile 里加一行 export PATH="$HOME/.local/bin:$PATH"），重新登录后生效。`;
}

// 写进 Agent 的 MCP 配置用完整路径，不依赖 PATH；Windows 上直接用自带的 Node，
// 因为不少 Agent 启动 MCP 服务时不经过 cmd，运行不了 .cmd 文件。
const mcpCommand = () =>
    process.platform === 'win32'
        ? {
              command: path.join(
                  process.resourcesPath,
                  'ai-runtime',
                  'node',
                  'node.exe'
              ),
              args: [path.join(cliDir(), 'dbdraft.cjs')],
          }
        : { command: launcher(), args: [] };

async function cliInstallStatus() {
    const base = {
        platform: process.platform,
        target: launcher(),
        mcp: mcpCommand(),
    };
    const reason = unsupportedReason();
    if (reason) {
        return { ...base, supported: false, reason, installed: false };
    }
    if (process.platform === 'win32') {
        const { value } = await readUserPath();
        return {
            ...base,
            supported: true,
            installed: pathHas(value, cliDir()),
            location: '当前用户的 PATH',
            note: NOTE_WIN,
        };
    }
    const link = readLink(linkPath());
    const installed = link.target === launcher();
    return {
        ...base,
        supported: true,
        installed,
        location: linkPath(),
        ...(link.exists && !installed
            ? {
                  conflict: link.target
                      ? `${linkPath()} 已指向别处（${link.target}），安装时会改为指向 DBDraft`
                      : `${linkPath()} 已存在且不是链接，不能安装；请先手动处理这个文件`,
              }
            : {}),
        note:
            process.platform === 'darwin'
                ? '新开的终端里可以直接用 dbdraft。'
                : linuxNote(),
    };
}

async function installCli() {
    const reason = unsupportedReason();
    if (reason) throw new Error(reason);
    if (process.platform === 'win32') {
        const current = await readUserPath();
        const next = addToPath(current.value, cliDir());
        if (next.changed) await writeUserPath(next.value, current.kind);
        return cliInstallStatus();
    }
    const file = linkPath();
    const link = readLink(file);
    if (link.exists && !link.target) {
        throw new Error(
            `${file} 已存在且不是链接，没有改动；请先手动处理这个文件`
        );
    }
    const target = launcher();
    await runPrivileged(
        () => {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            if (link.exists) fs.unlinkSync(file);
            fs.symlinkSync(target, file);
        },
        `mkdir -p ${shellQuote(path.dirname(file))} && ln -sfn ${shellQuote(target)} ${shellQuote(file)}`
    );
    return cliInstallStatus();
}

async function removeCli() {
    if (process.platform === 'win32') {
        const current = await readUserPath();
        const next = removeFromPath(current.value, cliDir());
        if (next.changed) await writeUserPath(next.value, current.kind);
        return cliInstallStatus();
    }
    const file = linkPath();
    // 只删指向 DBDraft 的链接，别人的同名文件不动。
    if (readLink(file).target === launcher()) {
        await runPrivileged(
            () => fs.unlinkSync(file),
            `rm -f ${shellQuote(file)}`
        );
    }
    return cliInstallStatus();
}

function registerCliInstallIpc(ipcMain, guardInternal) {
    const handle = (channel, fn) =>
        ipcMain.handle(channel, (event) => {
            guardInternal(event);
            return fn();
        });
    handle('cli-install:status', cliInstallStatus);
    handle('cli-install:install', installCli);
    handle('cli-install:remove', removeCli);
}

module.exports = {
    unsupportedReason,
    mcpCommand,
    cliInstallStatus,
    installCli,
    removeCli,
    registerCliInstallIpc,
};
