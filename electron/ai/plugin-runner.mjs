// Runs one plugin under `node --permission`, which already denies file access
// outside the plugin, child processes, workers and addons. Node 24 does not
// restrict the network, so the runner also removes every network entry point
// before the plugin loads: module resolution is limited to a few pure built-ins
// and the plugin's own files, and network globals are deleted.
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [entry, pluginDir] = process.argv.slice(2);
const ALLOWED_BUILTINS = new Set([
    'node:assert',
    'node:buffer',
    'node:crypto',
    'node:path',
    'node:string_decoder',
    'node:url',
    'node:util',
]);

const inside = (file) => {
    const rel = path.relative(pluginDir, file);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

registerHooks({
    resolve(specifier, context, nextResolve) {
        const result = nextResolve(specifier, context);
        const url = result.url;
        if (
            url.startsWith('node:')
                ? ALLOWED_BUILTINS.has(url)
                : url.startsWith('file:') && inside(fileURLToPath(url))
        ) {
            return result;
        }
        throw new Error(`插件不能加载 ${specifier}`);
    },
});

const denied = (what) => () => {
    throw new Error(`插件不能使用 ${what}`);
};
const getBuiltin = process.getBuiltinModule?.bind(process);
const lock = (target, key, value) =>
    Object.defineProperty(target, key, {
        value,
        writable: false,
        configurable: false,
        enumerable: false,
    });
lock(process, 'getBuiltinModule', (id) => {
    const name = String(id).startsWith('node:') ? String(id) : `node:${id}`;
    if (!ALLOWED_BUILTINS.has(name)) denied(name)();
    return getBuiltin(name);
});
lock(process, 'binding', denied('process.binding'));
lock(process, 'dlopen', denied('process.dlopen'));
for (const key of [
    'fetch',
    'WebSocket',
    'EventSource',
    'XMLHttpRequest',
    'WebAssembly',
]) {
    if (key in globalThis) lock(globalThis, key, undefined);
}

const send = process.send.bind(process);
let tools = null;

const describe = async () => {
    const mod = await import(pathToFileURL(entry).href);
    const list = Array.isArray(mod.tools) ? mod.tools : [];
    tools = new Map(
        list
            .filter((t) => t && typeof t.name === 'string')
            .map((t) => [t.name, t])
    );
    return [...tools.values()].map((t) => ({
        name: t.name,
        description: typeof t.description === 'string' ? t.description : '',
        parameters:
            t.parameters && typeof t.parameters === 'object'
                ? JSON.parse(JSON.stringify(t.parameters))
                : {},
        callable: typeof t.execute === 'function',
    }));
};

const call = async (name, args) => {
    const tool = tools?.get(name);
    if (typeof tool?.execute !== 'function') {
        throw new Error(`插件没有提供工具 ${name}`);
    }
    const value = await tool.execute(args ?? {});
    if (typeof value === 'string') return value;
    return JSON.stringify(value ?? null, null, 2) ?? '';
};

process.on('message', async (message) => {
    const { id, op } = message ?? {};
    try {
        const value =
            op === 'describe'
                ? await describe()
                : await call(message.tool, message.args);
        send({ id, ok: true, value });
    } catch (error) {
        send({
            id,
            ok: false,
            error: String(error?.message ?? error).slice(0, 2000),
        });
    }
});

process.on('disconnect', () => process.exit(0));
