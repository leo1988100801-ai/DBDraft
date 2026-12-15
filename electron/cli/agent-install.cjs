// 安装到 Agent 工具：Skill 按位置装（通用位置 ~/.agents/skills、Claude Code 的 ~/.claude/skills），
// MCP 按工具写进各自的配置（不带 --project，Agent 每次调用传 project）。
// 只增删 DBDraft 自己的文件和 dbdraft 一项；改配置文件前留一份备份；格式判断不了时不改动，给出手动配置的内容。
const { app } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { unsupportedReason, mcpCommand } = require('./cli-install.cjs');

let core;
const cliCore = () => (core ??= require(path.join(__dirname, 'cli-core.cjs')));

// 测试时用 DBDRAFT_TEST_AGENT_HOME 换成临时目录，不改真实的配置；也不读 CODEX_HOME 等真实设置。
const testHome = () => process.env.DBDRAFT_TEST_AGENT_HOME;
const agentEnv = () => {
    const test = testHome();
    const home = test || os.homedir();
    return {
        home,
        appData: test
            ? path.join(home, 'AppData', 'Roaming')
            : process.env.APPDATA || path.join(home, 'AppData', 'Roaming'),
        platform: process.platform,
        codexHome: test ? undefined : process.env.CODEX_HOME,
        copilotHome: test ? undefined : process.env.COPILOT_HOME,
        join: path.join,
        exists: fs.existsSync,
    };
};

const skillText = () => cliCore().renderSkill(app.getVersion());
const serverCommand = () => {
    const { command, args } = mcpCommand();
    return { command, args: [...args, 'mcp'] };
};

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
const isOurSkill = (text) =>
    !!text && text.includes(cliCore().SKILL_VERSION_MARK);

/** 本机能直接运行的 claude 程序（npm 装的 .cmd 不能不经命令行直接启动，不用）。 */
function findClaudeCli() {
    if (testHome()) return process.env.DBDRAFT_TEST_CLAUDE_CLI || null;
    const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
        if (!dir) continue;
        const file = path.join(dir, name);
        try {
            if (fs.statSync(file).isFile()) return file;
        } catch {
            // 不在这个目录
        }
    }
    return null;
}

function skillStates(env) {
    const expected = skillText();
    return cliCore().SKILL_LOCATIONS.map((loc) => {
        const file = path.join(loc.dir(env), 'SKILL.md');
        const text = readText(file);
        return {
            id: loc.id,
            label: loc.label,
            readers: loc.readers,
            path: file,
            installed: text !== undefined,
            version: skillVersion(text),
            current: text === expected,
        };
    });
}

function legacyState(env) {
    const file = path.join(cliCore().legacySkillDir(env), 'SKILL.md');
    return { path: file, installed: isOurSkill(readText(file)) };
}

function toolState(env, tool, expected, claudeCli) {
    const file = tool.file(env);
    const { entry, problem } = cliCore().MCP_FORMATS[tool.format].read(
        readText(file)
    );
    return {
        id: tool.id,
        label: tool.label,
        detected: tool.detect(env).some((p) => fs.existsSync(p)),
        path: file,
        installed: !!entry,
        current: cliCore().sameCommand(entry, expected),
        via: tool.id === 'claude-code' && claudeCli ? 'cli' : 'file',
        ...(problem ? { problem } : {}),
    };
}

function agentStatus() {
    const reason = unsupportedReason();
    const env = agentEnv();
    const expected = serverCommand();
    const claudeCli = findClaudeCli();
    return {
        version: app.getVersion(),
        supported: !reason,
        ...(reason ? { reason } : {}),
        skills: skillStates(env),
        legacySkill: legacyState(env),
        tools: cliCore().AGENT_TOOLS.map((t) =>
            toolState(env, t, expected, claudeCli)
        ),
    };
}

const pick = (list, ids) => list.filter((x) => ids.includes(x.id));

const claudeArgs = (entry) => [
    'mcp',
    'add-json',
    'dbdraft',
    JSON.stringify(entry),
    '--scope',
    'user',
];

/**
 * 列出要做的改动。remove 为 true 时列出要删除的内容。
 * 每项：{ target, path, action, content, note }，action 为 manual 的项不会执行。
 */
function plan(selection, remove) {
    const reason = unsupportedReason();
    if (reason) throw new Error(reason);
    const env = agentEnv();
    const expected = serverCommand();
    const claudeCli = findClaudeCli();
    const items = [];
    const skill = skillText();

    for (const loc of pick(cliCore().SKILL_LOCATIONS, selection.skills)) {
        const file = path.join(loc.dir(env), 'SKILL.md');
        const text = readText(file);
        if (remove) {
            if (text !== undefined) {
                items.push({
                    target: loc.label,
                    path: file,
                    action: 'delete',
                    content: '',
                });
            }
        } else {
            items.push({
                target: `Skill（${loc.label}）`,
                path: file,
                action:
                    text === undefined
                        ? 'create'
                        : text === skill
                          ? 'unchanged'
                          : 'update',
                content: skill,
                note: `${loc.readers} 会读取这里`,
            });
        }
        if (loc.id === 'agents') {
            const legacy = legacyState(env);
            if (legacy.installed) {
                items.push({
                    target: 'Skill（Cursor 旧位置）',
                    path: legacy.path,
                    action: 'delete',
                    content: '',
                    note: 'Cursor 也读取通用位置，旧位置的这份删除，避免出现两份',
                });
            }
        }
    }

    for (const tool of pick(cliCore().AGENT_TOOLS, selection.tools)) {
        const format = cliCore().MCP_FORMATS[tool.format];
        const file = tool.file(env);
        const text = readText(file);
        const { entry, problem } = format.read(text);
        const target = `MCP（${tool.label}）`;
        if (remove && !entry) continue;
        if (problem) {
            items.push({
                target,
                path: file,
                action: 'manual',
                content: remove ? '' : format.snippet(expected, tool.extra),
                note: remove
                    ? `${problem}。请在这个文件里手动删除 dbdraft 一项`
                    : `${problem}。没有改动，请把下面的内容手动加进这个文件`,
            });
            continue;
        }
        if (tool.id === 'claude-code' && claudeCli) {
            const merged = { ...tool.extra, ...expected };
            items.push({
                target,
                path: file,
                action: remove
                    ? 'remove'
                    : sameCommand(entry, expected)
                      ? 'unchanged'
                      : 'command',
                content: remove
                    ? `claude mcp remove dbdraft --scope user`
                    : `claude mcp add-json dbdraft '${JSON.stringify(merged)}' --scope user`,
                note: '用 Claude Code 自己的命令修改',
            });
            continue;
        }
        const next = remove ? null : expected;
        items.push({
            target,
            path: file,
            action: remove
                ? 'remove'
                : text === undefined
                  ? 'create'
                  : sameCommand(entry, expected)
                    ? 'unchanged'
                    : entry
                      ? 'update'
                      : 'add',
            content: remove ? '' : format.snippet(expected, tool.extra),
            note: [
                text === undefined
                    ? '新建这个文件'
                    : `只${remove ? '删除' : '加入或更新'} dbdraft 一项，其他内容不变；改动前在同目录留一份 ${path.basename(file)}.dbdraft-backup`,
                tool.id === 'claude-code'
                    ? 'Claude Code 运行时会改写这个文件，请先关掉 Claude Code 再确认'
                    : '',
            ]
                .filter(Boolean)
                .join('；'),
            apply: () => format.write(readText(file), next, tool.extra),
        });
    }
    return items;
}

const sameCommand = (a, b) => cliCore().sameCommand(a, b);

const publicItem = (item) => {
    const copy = { ...item };
    delete copy.apply;
    return copy;
};

function agentPreview(selection) {
    return { files: plan(selection, selection.remove).map(publicItem) };
}

function removeSkillFile(file) {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    try {
        fs.rmdirSync(path.dirname(file));
    } catch {
        // 目录里还有别的文件时保留
    }
}

function writeConfig(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.dbdraft-backup`);
    fs.writeFileSync(file, text, 'utf8');
}

function runClaude(remove) {
    const cli = findClaudeCli();
    const run = (args) =>
        execFileSync(cli, args, {
            stdio: 'pipe',
            windowsHide: true,
            timeout: 30000,
        });
    const status = agentStatus().tools.find((t) => t.id === 'claude-code');
    if (status.installed) run(['mcp', 'remove', 'dbdraft', '--scope', 'user']);
    if (!remove) {
        const tool = cliCore().findTool('claude-code');
        run(claudeArgs({ ...tool.extra, ...serverCommand() }));
    }
}

function apply(selection, remove) {
    const items = plan(selection, remove);
    const skill = skillText();
    for (const item of items) {
        if (item.action === 'unchanged' || item.action === 'manual') continue;
        if (item.action === 'delete') removeSkillFile(item.path);
        else if (item.action === 'command' || (remove && !item.apply))
            runClaude(remove);
        else if (item.apply) writeConfig(item.path, item.apply());
        else {
            fs.mkdirSync(path.dirname(item.path), { recursive: true });
            fs.writeFileSync(item.path, skill, 'utf8');
        }
    }
    return agentStatus();
}

const SKILL_IDS = ['agents', 'claude'];

/** 只接受已知的位置和工具。 */
function cleanSelection(options) {
    const o = options && typeof options === 'object' ? options : {};
    const toolIds = cliCore().AGENT_TOOLS.map((t) => t.id);
    const list = (v, known) =>
        Array.isArray(v) ? v.filter((x) => known.includes(x)) : [];
    return {
        skills: list(o.skills, SKILL_IDS),
        tools: list(o.tools, toolIds),
        remove: o.remove === true,
    };
}

function registerAgentInstallIpc(ipcMain, guardInternal) {
    const handle = (channel, fn) =>
        ipcMain.handle(channel, (event, options) => {
            guardInternal(event);
            return fn(cleanSelection(options));
        });
    handle('agent-install:status', () => agentStatus());
    handle('agent-install:preview', (s) => agentPreview(s));
    handle('agent-install:install', (s) => apply(s, false));
    handle('agent-install:remove', (s) => apply(s, true));
}

module.exports = {
    agentEnv,
    serverCommand,
    agentStatus,
    agentPreview,
    registerAgentInstallIpc,
};
