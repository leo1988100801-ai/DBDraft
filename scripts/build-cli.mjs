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
    // 界面代码里有少量模块级的 window 读取，命令行里给一个空对象。
    banner: { js: 'var window = globalThis.window ?? {};' },
});
