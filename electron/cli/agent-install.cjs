// 安装到 Agent 工具（目前只有 Cursor）：写 ~/.cursor/skills/dbdraft/SKILL.md，
// 可选在 ~/.cursor/mcp.json 的 mcpServers 里加 dbdraft 一项（不带 --project，Agent 每次调用传 project）。
// 只增删 DBDraft 自己的文件和条目；改 mcp.json 前留一份备份。
const { app } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { unsupportedReason, mcpCommand } = require('./cli-install.cjs');
const {
    parseMcpConfig,
    withServer,
    withoutServer,
    serializeMcpConfig,
    sameEntry,
} = require('./mcp-config.cjs');

// 测试时用 DBDRAFT_TEST_AGENT_HOME 换成临时目录，不改真实的 Cursor 配置。
const home = () => process.env.DBDRAFT_TEST_AGENT_HOME || os.homedir();
const cursorDir = () => path.join(home(), '.cursor');
const skillDir = () => path.join(cursorDir(), 'skills', 'dbdraft');
const skillFile = () => path.join(skillDir(), 'SKILL.md');
const mcpFile = () => path.join(cursorDir(), 'mcp.json');
const SERVER = 'dbdraft';

let core;
const cliCore = () => (core ??= require(path.join(__dirname, 'cli-core.cjs')));
const skillText = () => cliCore().renderSkill(app.getVersion());

const readText = (file) => {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch (error) {
        if (error?.code === 'ENOENT') return undefined;
        throw error;
    }
};

const skillVersion = (text) => {
    const mark = cliCore().SKILL_VERSION_MARK;
    const m = text?.match(new RegExp(`${mark}:\\s*([^\\s（]+)`));
    return m ? m[1] : null;
};

const serverEntry = () => {
    const { command, args } = mcpCommand();
    return { command, args: [...args, 'mcp'] };
};

/** 读 mcp.json；文件不存在时为空配置，解析不了时带上原因，不做任何改动。 */
function readMcp() {
    const text = readText(mcpFile());
    if (text === undefined) return { exists: false, config: {} };
    const parsed = parseMcpConfig(text);
    if (parsed.error) {
        return {
            exists: true,
            text,
            error: `${mcpFile()} 解析失败（${parsed.error}），没有改动；请先在 Cursor 里修正这个文件`,
        };
    }
    return { exists: true, text, config: parsed.config };
}

function writeMcp(current, config) {
    fs.mkdirSync(cursorDir(), { recursive: true });
    if (current.exists) {
        fs.copyFileSync(mcpFile(), `${mcpFile()}.dbdraft-backup`);
    }
    fs.writeFileSync(
        mcpFile(),
        serializeMcpConfig(config, current.text),
        'utf8'
    );
}

function agentStatus() {
    const reason = unsupportedReason();
    const version = app.getVersion();
    const installedSkill = readText(skillFile());
    const mcp = readMcp();
    const entry = mcp.config?.mcpServers?.[SERVER];
    const expected = serverEntry();
    const installedVersion = skillVersion(installedSkill);
    return {
        version,
        supported: !reason,
        ...(reason ? { reason } : {}),
        cursor: {
            detected: fs.existsSync(cursorDir()),
            skill: {
                path: skillFile(),
                installed: installedSkill !== undefined,
                version: installedVersion,
                current:
                    installedSkill !== undefined &&
                    !reason &&
                    installedSkill === skillText(),
            },
            mcp: {
                path: mcpFile(),
                installed: !!entry,
                current: sameEntry(entry, expected),
                ...(mcp.error ? { error: mcp.error } : {}),
            },
        },
    };
}

/** 安装前给用户看的内容：每个文件的路径、动作和要写入的内容。 */
function agentPreview(options = {}) {
    const reason = unsupportedReason();
    if (reason) throw new Error(reason);
    const withMcp = options.mcp !== false;
    const skill = skillText();
    const installedSkill = readText(skillFile());
    const files = [
        {
            path: skillFile(),
            action:
                installedSkill === undefined
                    ? 'create'
                    : installedSkill === skill
                      ? 'unchanged'
                      : 'update',
            content: skill,
        },
    ];
    if (withMcp) {
        const mcp = readMcp();
        if (mcp.error) throw new Error(mcp.error);
        const entry = mcp.config.mcpServers?.[SERVER];
        const expected = serverEntry();
        files.push({
            path: mcpFile(),
            action: !mcp.exists
                ? 'create'
                : sameEntry(entry, expected)
                  ? 'unchanged'
                  : entry
                    ? 'update'
                    : 'add',
            content: JSON.stringify(
                { mcpServers: { [SERVER]: expected } },
                null,
                2
            ),
            note: mcp.exists
                ? '只在 mcpServers 里加入或更新 dbdraft 一项，其他条目不变；写入前在同目录留一份 mcp.json.dbdraft-backup'
                : '新建这个文件',
        });
    }
    return { files };
}

function agentInstall(options = {}) {
    const preview = agentPreview(options);
    const [skill, mcpPreview] = preview.files;
    if (skill.action !== 'unchanged') {
        fs.mkdirSync(skillDir(), { recursive: true });
        fs.writeFileSync(skillFile(), skill.content, 'utf8');
    }
    if (mcpPreview && mcpPreview.action !== 'unchanged') {
        const current = readMcp();
        if (current.error) throw new Error(current.error);
        writeMcp(current, withServer(current.config, SERVER, serverEntry()));
    }
    return agentStatus();
}

function agentRemove() {
    if (fs.existsSync(skillFile())) fs.unlinkSync(skillFile());
    try {
        fs.rmdirSync(skillDir());
    } catch {
        // 目录里还有别的文件时保留
    }
    const current = readMcp();
    if (current.error) throw new Error(current.error);
    if (current.config.mcpServers?.[SERVER]) {
        writeMcp(current, withoutServer(current.config, SERVER));
    }
    return agentStatus();
}

function registerAgentInstallIpc(ipcMain, guardInternal) {
    const handle = (channel, fn) =>
        ipcMain.handle(channel, (event, options) => {
            guardInternal(event);
            return fn(
                options && typeof options === 'object'
                    ? { mcp: options.mcp !== false }
                    : {}
            );
        });
    handle('agent-install:status', agentStatus);
    handle('agent-install:preview', agentPreview);
    handle('agent-install:install', agentInstall);
    handle('agent-install:remove', agentRemove);
}

module.exports = {
    agentStatus,
    agentPreview,
    agentInstall,
    agentRemove,
    registerAgentInstallIpc,
};
