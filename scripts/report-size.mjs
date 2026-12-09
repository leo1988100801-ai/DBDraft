#!/usr/bin/env node
// Lists installer sizes and what the unpacked app is made of, then fails when
// an installer is over its limit in scripts/size-limits.json.
// Usage: node scripts/report-size.mjs [--platform <名称>] [--release <目录>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : fallback;
};
const releaseDir = path.resolve(root, arg('release', 'release'));
const platform = arg('platform', process.platform);
const { limits } = JSON.parse(
    fs.readFileSync(path.join(root, 'scripts', 'size-limits.json'), 'utf8')
);

const MB = 1024 * 1024;
const fmt = (bytes) => `${(bytes / MB).toFixed(1)} MB`;

const sizeOf = (target) => {
    if (!fs.existsSync(target)) return null;
    const stat = fs.lstatSync(target);
    if (!stat.isDirectory()) return stat.size;
    let total = 0;
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue;
        total += sizeOf(path.join(target, entry.name)) ?? 0;
    }
    return total;
};

/** win-unpacked, linux-unpacked, mac*\/DBDraft.app */
function unpackedApps() {
    const found = [];
    for (const entry of fs.readdirSync(releaseDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const dir = path.join(releaseDir, entry.name);
        if (entry.name.endsWith('-unpacked')) {
            found.push({
                label: entry.name,
                dir,
                resources: path.join(dir, 'resources'),
                locales: path.join(dir, 'locales'),
            });
            continue;
        }
        for (const child of fs.readdirSync(dir)) {
            if (!child.endsWith('.app')) continue;
            const app = path.join(dir, child);
            found.push({
                label: `${entry.name}/${child}`,
                dir: app,
                resources: path.join(app, 'Contents', 'Resources'),
                locales: null,
            });
        }
    }
    return found;
}

const lines = [
    `## 安装包体积（${platform}）`,
    '',
    '| 文件 | 大小 | 上限 | 结果 |',
    '| --- | --- | --- | --- |',
];
const failures = [];
const installers = fs
    .readdirSync(releaseDir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(exe|dmg|zip|AppImage|deb)$/.test(e.name))
    .map((e) => e.name)
    .sort();
for (const name of installers) {
    const size = fs.statSync(path.join(releaseDir, name)).size;
    const limit = limits.find((l) => new RegExp(l.pattern).test(name));
    const over = limit && size > limit.maxMB * MB;
    if (over)
        failures.push(
            `${name} 为 ${fmt(size)}，超过「${limit.name}」上限 ${limit.maxMB} MB`
        );
    lines.push(
        `| ${name} | ${fmt(size)} | ${limit ? `${limit.maxMB} MB` : '—'} | ${limit ? (over ? '超出' : '通过') : '未设上限'} |`
    );
}

for (const app of unpackedApps()) {
    const total = sizeOf(app.dir);
    const parts = [
        ['主程序（app.asar）', path.join(app.resources, 'app.asar')],
        [
            '主程序未打包部分（app.asar.unpacked）',
            path.join(app.resources, 'app.asar.unpacked'),
        ],
        [
            'AI 运行环境依赖包（ai-runtime/app）',
            path.join(app.resources, 'ai-runtime', 'app'),
        ],
        [
            'AI 运行环境 Node（ai-runtime/node）',
            path.join(app.resources, 'ai-runtime', 'node'),
        ],
        ['界面语言包（locales）', app.locales],
    ]
        .map(([label, p]) => [label, p ? sizeOf(p) : null])
        .filter(([, size]) => size !== null);
    const known = parts.reduce((sum, [, size]) => sum + size, 0);
    lines.push(
        '',
        `### 解压后：${app.label}（共 ${fmt(total)}）`,
        '',
        '| 部分 | 大小 |',
        '| --- | --- |'
    );
    for (const [label, size] of parts)
        lines.push(`| ${label} | ${fmt(size)} |`);
    lines.push(`| Electron 本体及其他 | ${fmt(total - known)} |`);
}

const report = `${lines.join('\n')}\n`;
process.stdout.write(report);
fs.writeFileSync(path.join(releaseDir, `size-report-${platform}.md`), report);
if (process.env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);

if (failures.length) {
    console.error(
        `\n安装包超过体积上限：\n- ${failures.join('\n- ')}\n确需调高时修改 scripts/size-limits.json，并在发布说明里写明原因。`
    );
    process.exit(1);
}
