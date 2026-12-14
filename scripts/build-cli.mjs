// 把命令行用到的界面逻辑（读项目、导出 DDL、比较等）打包成主进程能直接加载的一个文件。
import { build } from 'esbuild';

const entry = process.argv[2] ?? 'src/cli/index.ts';
const outfile = process.argv[3] ?? 'dist-electron/cli-core.cjs';

await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    tsconfig: 'tsconfig.app.json',
    minify: true,
    legalComments: 'none',
    logLevel: 'error',
    loader: {
        '.png': 'empty',
        '.svg': 'empty',
        '.jpg': 'empty',
        '.css': 'empty',
    },
    define: { 'import.meta.env': '{}' },
    // 读视图依赖时只用 PostgreSQL 语法解析，不带其他数据库的语法（完整版约 2.5 MB）。
    alias: { 'node-sql-parser': 'node-sql-parser/build/postgresql' },
    // 界面代码里有少量 window、localStorage 读取（如生成关系图编号），命令行里给空对象和只在内存里的存储。
    banner: {
        js: [
            'var window = globalThis.window ?? {};',
            'var localStorage = globalThis.localStorage ?? (() => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k), clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; })();',
        ].join('\n'),
    },
});
