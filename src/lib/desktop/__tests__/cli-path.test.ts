import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const {
    pathHas,
    addToPath,
    removeFromPath,
} = require('../../../../electron/cli/path-list.cjs');

const env = {
    USERPROFILE: 'C:\\Users\\张三',
    LocalAppData: 'C:\\Users\\张三\\AppData\\Local',
};
const dir =
    'C:\\Users\\张三\\AppData\\Local\\Programs\\DBDraft\\resources\\cli';

describe('安装命令行工具：用户 PATH', () => {
    it('加入时保留原有条目的写法，已经有了就不重复加', () => {
        const before = '%USERPROFILE%\\bin;C:\\Tools';
        const added = addToPath(before, dir, env);
        expect(added).toEqual({ value: `${before};${dir}`, changed: true });
        expect(addToPath(added.value, dir, env).changed).toBe(false);
        expect(addToPath('', dir, env).value).toBe(dir);
    });

    it('判断是否已加入时忽略大小写、引号、结尾斜杠，并展开 %变量%', () => {
        expect(
            pathHas(
                '"%LOCALAPPDATA%\\Programs\\DBDraft\\resources\\CLI\\";C:\\Tools',
                dir,
                env
            )
        ).toBe(true);
        expect(pathHas('C:\\Tools;;', dir, env)).toBe(false);
        expect(pathHas(`${dir}2`, dir, env)).toBe(false);
    });

    it('移除时去掉全部重复的条目，其他条目原样保留', () => {
        const value = `C:\\Tools;${dir};%USERPROFILE%\\bin;${dir.toUpperCase()}\\`;
        expect(removeFromPath(value, dir, env)).toEqual({
            value: 'C:\\Tools;%USERPROFILE%\\bin',
            changed: true,
        });
        expect(removeFromPath('C:\\Tools', dir, env)).toEqual({
            value: 'C:\\Tools',
            changed: false,
        });
        expect(removeFromPath(dir, dir, env).value).toBe('');
    });
});
