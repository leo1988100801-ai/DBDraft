// Preloaded into the AI runtime when DBDRAFT_AI_TRACE points at an output
// file (development only). Appends every module URL, native addon and file
// read under node_modules, one per line, for scripts/ai-runtime-keep.mjs.
import fs from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';

const out = process.env.DBDRAFT_AI_TRACE;
const appendFileSync = fs.appendFileSync;
const seen = new Set();
const record = (entry) => {
    if (seen.has(entry)) return;
    seen.add(entry);
    try {
        appendFileSync(out, `${entry}\n`);
    } catch {
        // Tracing must never break the runtime.
    }
};

registerHooks({
    resolve(specifier, context, next) {
        const result = next(specifier, context);
        if (result?.url?.startsWith('file:')) record(result.url);
        return result;
    },
    load(url, context, next) {
        if (url.startsWith('file:')) record(url);
        return next(url, context);
    },
});

const dlopen = process.dlopen;
process.dlopen = function (module, filename, ...rest) {
    record(`dlopen:${filename}`);
    return dlopen.call(this, module, filename, ...rest);
};

const toPath = (file) => {
    if (typeof file === 'string') return file;
    if (file instanceof URL) return fileURLToPath(file);
    if (Buffer.isBuffer(file)) return file.toString();
    return null;
};

const wrapRead = (target, name) => {
    const original = target[name];
    target[name] = function (file, ...rest) {
        const text = toPath(file);
        if (text?.includes('node_modules')) record(`read:${text}`);
        return original.call(this, file, ...rest);
    };
    Object.assign(target[name], original);
};

wrapRead(fs, 'readFileSync');
wrapRead(fs, 'readFile');
wrapRead(fs, 'createReadStream');
wrapRead(fs.promises, 'readFile');
syncBuiltinESMExports();
