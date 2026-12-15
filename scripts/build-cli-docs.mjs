// 更新 docs/help 下由定义生成的调用文档：命令行参考、MCP 工具参考，以及 agents.md 里的配置位置表。
// 要先有 dist-electron/cli-core.cjs（scripts/build-cli.mjs 生成）。内容没变时不改文件。
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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
const { renderReferences, mergeAgentTable } = createRequire(import.meta.url)(
    coreFile
);

const help = path.join(root, 'docs', 'help');
const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
const changed = [];

/** 写文件时沿用原来的换行符，避免只因换行符不同产生改动。 */
const write = (file, text) => {
    const prev = read(file);
    const eol = prev.includes('\r\n') ? '\r\n' : '\n';
    const next = text.replace(/\r?\n/g, eol);
    if (next === prev) return;
    writeFileSync(file, next);
    changed.push(path.relative(root, file));
};

const { cli, mcp } = renderReferences();
write(path.join(help, 'cli-reference.md'), cli);
write(path.join(help, 'mcp-reference.md'), mcp);
const agents = path.join(help, 'agents.md');
write(agents, mergeAgentTable(read(agents)));

console.log(
    changed.length
        ? `已更新调用文档：${changed.join('、')}`
        : '调用文档已是最新'
);
