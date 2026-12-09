import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { visualizer } from 'rollup-plugin-visualizer';
import path from 'path';
import fs from 'fs';
import UnpluginInjectPreload from 'unplugin-inject-preload/vite';

const { version } = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')
);

// https://vitejs.dev/config/
export default defineConfig({
    define: {
        __APP_VERSION__: JSON.stringify(version),
    },
    plugins: [
        react(),
        visualizer({
            filename: './stats/stats.html',
            open: false,
        }),
        UnpluginInjectPreload({
            files: [
                {
                    entryMatch: /logo-light.png$/,
                    outputMatch: /logo-light-.*.png$/,
                },
                {
                    entryMatch: /logo-dark.png$/,
                    outputMatch: /logo-dark-.*.png$/,
                },
            ],
        }),
    ],
    resolve: {
        alias: [
            { find: '@', replacement: path.resolve(__dirname, './src') },
            {
                find: /^monaco-editor$/,
                replacement: path.resolve(
                    __dirname,
                    './src/components/code-snippet/monaco.ts'
                ),
            },
        ],
    },
    build: {
        rollupOptions: {
            external: (id) => /__test__/.test(id),
        },
    },
});
