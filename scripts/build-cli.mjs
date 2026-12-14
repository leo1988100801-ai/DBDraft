// 把命令行用到的界面逻辑（读项目、导出 DDL、比较等）打包成主进程能直接加载的文件。
// 解析建表语句要带全部数据库的 SQL 语法（约 2.5 MB），单独打一个文件，只在 new --from-ddl 时加载。
import { build } from 'esbuild';

const common = {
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
    // 界面代码里有少量 window、localStorage 读取（如生成关系图编号），命令行里给空对象和只在内存里的存储。
    banner: {
        js: [
            'var window = globalThis.window ?? {};',
            'var localStorage = globalThis.localStorage ?? (() => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k), clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; })();',
        ].join('\n'),
    },
};

await build({
    ...common,
    entryPoints: ['src/cli/index.ts'],
    outfile: 'dist-electron/cli-core.cjs',
    // 读视图依赖时只用 PostgreSQL 语法解析，不带其他数据库的语法。
    alias: { 'node-sql-parser': 'node-sql-parser/build/postgresql' },
});

await build({
    ...common,
    entryPoints: ['src/cli/sql-import-entry.ts'],
    outfile: 'dist-electron/cli-sql-import.cjs',
});
