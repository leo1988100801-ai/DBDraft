// Regenerates market/index.json from market/skills/<name>/.
// Each package has SKILL.md, optional text attachments, and market.json with
// display metadata (title, version, author, tags) that is not shipped.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const marketDir = path.join(root, 'market');
const skillsDir = path.join(marketDir, 'skills');

const frontmatter = (text) => {
    const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    if (!match) throw new Error('missing frontmatter');
    const meta = {};
    for (const line of match[1].split(/\r?\n/)) {
        const m = /^([\w-]+)\s*:\s*(.*)$/.exec(line);
        if (!m) continue;
        const value = m[2].trim();
        meta[m[1]] = /^\[.*\]$/.test(value)
            ? value
                  .slice(1, -1)
                  .split(',')
                  .map((v) => v.trim())
                  .filter(Boolean)
            : value;
    }
    return meta;
};

const skills = fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
    .map((name) => {
        const dir = path.join(skillsDir, name);
        const meta = frontmatter(
            fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8')
        );
        if (meta.name !== name) {
            throw new Error(`${name}: frontmatter name is ${meta.name}`);
        }
        const extra = JSON.parse(
            fs.readFileSync(path.join(dir, 'market.json'), 'utf8')
        );
        const files = fs
            .readdirSync(dir, { recursive: true, withFileTypes: true })
            .filter((e) => e.isFile() && e.name !== 'market.json')
            .map((e) =>
                path
                    .relative(dir, path.join(e.parentPath ?? e.path, e.name))
                    .replaceAll('\\', '/')
            )
            .sort()
            .map((rel) => {
                const data = fs.readFileSync(path.join(dir, rel));
                return {
                    path: rel,
                    size: data.length,
                    sha256: createHash('sha256').update(data).digest('hex'),
                };
            });
        return {
            name,
            title: extra.title ?? name,
            description: meta.description,
            databases: Array.isArray(meta.databases) ? meta.databases : null,
            version: extra.version ?? '1.0.0',
            author: extra.author ?? '',
            tags: extra.tags ?? [],
            files,
        };
    });

const index = {
    format: 1,
    title: 'DBDraft 官方源',
    description: 'DBDraft 整理的数据库设计规范，只包含文本，安装前可以预览。',
    skills,
};
fs.writeFileSync(
    path.join(marketDir, 'index.json'),
    `${JSON.stringify(index, null, 2)}\n`
);
console.log(`market/index.json: ${skills.length} skills`);
