// Harness plugin that exposes installed DBDraft plugins as tools. Each plugin
// runs in its own permission-restricted Node process with an empty
// environment; only tools declared in its manifest are registered.
import { fork } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const requireFromApp = createRequire(
    path.join(process.env.DBDRAFT_AI_APP_DIR, 'package.json')
);
const { defineTool } = await import(
    pathToFileURL(requireFromApp.resolve('@deepseek-ai/dsh-tools')).href
);

const RUNNER = fileURLToPath(new URL('./plugin-runner.mjs', import.meta.url));
const DESCRIBE_TIMEOUT_MS = 10000;
const CALL_TIMEOUT_MS = 30000;
const MAX_RESULT = 20000;

export const name = 'dbdraft-plugin-host';
export const inject = ['tools'];

class PluginProcess {
    constructor(plugin) {
        this.plugin = plugin;
        this.child = null;
        this.pending = new Map();
        this.seq = 0;
    }

    spawn() {
        const child = fork(RUNNER, [this.plugin.entry, this.plugin.dir], {
            execArgv: [
                '--permission',
                `--allow-fs-read=${RUNNER}`,
                `--allow-fs-read=${this.plugin.dir}`,
            ],
            // Not the plugin directory: Windows cannot replace a directory
            // that is a running process's working directory.
            cwd: path.dirname(RUNNER),
            env: process.env.SYSTEMROOT
                ? { SYSTEMROOT: process.env.SYSTEMROOT }
                : {},
            stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
            windowsHide: true,
        });
        let stderr = '';
        child.stderr.on('data', (chunk) => {
            stderr = (stderr + chunk.toString()).slice(-2000);
        });
        child.on('message', (message) => {
            const waiter = this.pending.get(message?.id);
            if (!waiter) return;
            this.pending.delete(message.id);
            clearTimeout(waiter.timer);
            if (message.ok) waiter.resolve(message.value);
            else waiter.reject(new Error(message.error));
        });
        child.on('exit', (code) => {
            if (this.child === child) this.child = null;
            const reason = new Error(
                `插件进程已退出（${code}）${stderr ? `：${stderr.trim()}` : ''}`
            );
            for (const waiter of this.pending.values()) {
                clearTimeout(waiter.timer);
                waiter.reject(reason);
            }
            this.pending.clear();
        });
        this.child = child;
        return child;
    }

    request(message, timeoutMs) {
        const child = this.child ?? this.spawn();
        const id = ++this.seq;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                child.kill();
                reject(new Error(`插件 ${timeoutMs / 1000} 秒内没有返回结果`));
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            child.send({ id, ...message });
        });
    }

    stop() {
        this.child?.kill();
        this.child = null;
    }
}

const toolName = (plugin, tool) => `${plugin.name.replace(/-/g, '_')}__${tool}`;

export async function apply(ctx, config) {
    const processes = [];
    for (const plugin of config?.plugins ?? []) {
        const proc = new PluginProcess(plugin);
        processes.push(proc);
        let offered;
        try {
            offered = await proc.request(
                { op: 'describe' },
                DESCRIBE_TIMEOUT_MS
            );
        } catch (error) {
            console.error(`[plugin-host] ${plugin.name}: ${error.message}`);
            proc.stop();
            continue;
        }
        for (const tool of offered) {
            if (!tool.callable || !plugin.tools.includes(tool.name)) continue;
            try {
                ctx.tools.register(
                    defineTool({
                        name: toolName(plugin, tool.name),
                        description: `【插件：${plugin.title}】${tool.description}`,
                        parameters: tool.parameters,
                        output: {
                            schema: { type: 'string' },
                            render: (_args, value) => [
                                { type: 'text', text: value },
                            ],
                        },
                        execute: async (args) => {
                            const value = String(
                                await proc.request(
                                    { op: 'call', tool: tool.name, args },
                                    CALL_TIMEOUT_MS
                                )
                            );
                            return value.length > MAX_RESULT
                                ? `${value.slice(0, MAX_RESULT)}\n…（结果太长，已截断）`
                                : value;
                        },
                    })
                );
            } catch (error) {
                console.error(
                    `[plugin-host] ${plugin.name}.${tool.name}: ${error.message}`
                );
            }
        }
    }
    ctx.on?.('dispose', () => processes.forEach((p) => p.stop()));
}
