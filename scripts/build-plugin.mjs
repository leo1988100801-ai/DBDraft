// 更新仓库里的 Cursor 插件包（plugins/dbdraft）：Skill 由命令行的同一份定义生成，版本号跟随 package.json。
// 要先有 dist-electron/cli-core.cjs（scripts/build-cli.mjs 生成）。内容没变时不改文件。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const coreFile = path.join(root, 'dist-electron', 'cli-core.cjs');
if (!existsSync(coreFile)) {
    console.error(
        '缺少 dist-electron/cli-core.cjs，请先执行 npm run build:electron'
    );
    process.exit(1);
}
const { renderSkill } = createRequire(import.meta.url)(coreFile);
const { version } = JSON.parse(
    readFileSync(path.join(root, 'package.json'), 'utf8')
);

const pluginDir = path.join(root, 'plugins', 'dbdraft');

/** 写文件时沿用原来的换行符，避免只因换行符不同产生改动。 */
const writeKeepingEol = (file, text) => {
    const prev = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const eol = prev.includes('\r\n') ? '\r\n' : '\n';
    const next = text.replace(/\r?\n/g, eol);
    if (next === prev) return false;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, next);
    return true;
};

const changed = [];

const skillFile = path.join(pluginDir, 'skills', 'dbdraft', 'SKILL.md');
if (writeKeepingEol(skillFile, renderSkill(version, 'plugin')))
    changed.push(skillFile);

const manifestFile = path.join(pluginDir, '.cursor-plugin', 'plugin.json');
const manifest = readFileSync(manifestFile, 'utf8');
const nextManifest = manifest.replace(
    /("version":\s*")[^"]*(")/,
    `$1${version}$2`
);
if (nextManifest !== manifest) {
    writeFileSync(manifestFile, nextManifest);
    changed.push(manifestFile);
}

console.log(
    changed.length
        ? `已更新插件包：${changed.map((f) => path.relative(root, f)).join('、')}`
        : '插件包已是最新'
);
