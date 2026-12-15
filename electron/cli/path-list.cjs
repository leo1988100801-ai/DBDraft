// Windows 用户 PATH 的增删：按分号分隔，比较时展开 %变量%、去掉引号和结尾的斜杠、忽略大小写；
// 不改动其他条目的原始写法（如 %USERPROFILE%\bin）。
const expandVars = (text, env) =>
    text.replace(/%([^%]+)%/g, (whole, name) => {
        const key = Object.keys(env).find(
            (k) => k.toLowerCase() === name.toLowerCase()
        );
        return key ? env[key] : whole;
    });

const normalize = (entry, env) =>
    expandVars(entry.trim().replace(/^"(.*)"$/, '$1'), env)
        .replace(/[\\/]+$/, '')
        .toLowerCase();

const entriesOf = (value) =>
    String(value ?? '')
        .split(';')
        .filter((e) => e.trim());

function pathHas(value, dir, env = process.env) {
    const wanted = normalize(dir, env);
    return entriesOf(value).some((e) => normalize(e, env) === wanted);
}

/** 返回加入 dir 后的 PATH；已经有了时原样返回。 */
function addToPath(value, dir, env = process.env) {
    if (pathHas(value, dir, env)) return { value, changed: false };
    return { value: [...entriesOf(value), dir].join(';'), changed: true };
}

/** 返回去掉 dir 后的 PATH（去掉全部重复的条目）。 */
function removeFromPath(value, dir, env = process.env) {
    const wanted = normalize(dir, env);
    const kept = entriesOf(value).filter((e) => normalize(e, env) !== wanted);
    const changed = kept.length !== entriesOf(value).length;
    return { value: changed ? kept.join(';') : value, changed };
}

module.exports = { pathHas, addToPath, removeFromPath };
