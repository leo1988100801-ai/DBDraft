import { CliError, EXIT } from './args';

/**
 * 连接配置文件（.ini），每段一个连接，段名就是连接名：
 *
 *   [测试库]
 *   type = postgresql
 *   host = 10.0.0.1
 *   port = 5432
 *   user = reader
 *   database = risk
 *   ssl = false
 *   env = test
 *   readonly = true
 *
 * 以 ; 或 # 开头的行是注释。不能写密码。
 */
export type IniSections = Map<string, Record<string, string>>;

const PASSWORD_KEYS = new Set(['password', 'passwd', 'pwd', 'pass', 'secret']);

export const parseIni = (text: string, file: string): IniSections => {
    const sections: IniSections = new Map();
    let current: Record<string, string> | undefined;
    text.replace(/^\uFEFF/, '')
        .split(/\r?\n/)
        .forEach((raw, index) => {
            const line = raw.trim();
            if (!line || line.startsWith(';') || line.startsWith('#')) return;
            const section = /^\[(.+)\]$/.exec(line);
            if (section) {
                const name = section[1].trim();
                if (!name) {
                    throw new CliError(
                        `${file} 第 ${index + 1} 行：段名不能为空`,
                        EXIT.USAGE
                    );
                }
                current = {};
                sections.set(name, current);
                return;
            }
            const eq = line.indexOf('=');
            if (eq <= 0 || !current) {
                throw new CliError(
                    `${file} 第 ${index + 1} 行看不懂：应为“[连接名]”或“键 = 值”`,
                    EXIT.USAGE
                );
            }
            const key = line.slice(0, eq).trim().toLowerCase();
            if (PASSWORD_KEYS.has(key)) {
                throw new CliError(
                    `${file} 第 ${index + 1} 行：配置文件里不能写密码，密码只能在终端里输入或在 DBDraft 里填写`,
                    EXIT.DENIED
                );
            }
            current[key] = line
                .slice(eq + 1)
                .trim()
                .replace(/^(["'])(.*)\1$/, '$2');
        });
    return sections;
};

/** 按段名找连接（不区分大小写）；只有一段时可以不写段名。 */
export const pickSection = (
    sections: IniSections,
    name: string,
    file: string
): [string, Record<string, string>] => {
    const names = [...sections.keys()];
    if (!names.length) {
        throw new CliError(`${file} 里没有连接`, EXIT.USAGE);
    }
    if (!name) {
        if (names.length === 1) return [names[0], sections.get(names[0])!];
        throw new CliError(
            `${file} 里有多个连接（${names.join('、')}），请指定连接名`,
            EXIT.USAGE
        );
    }
    const found = names.find(
        (n) => n.toLowerCase() === name.trim().toLowerCase()
    );
    if (!found) {
        throw new CliError(
            `${file} 里没有名为「${name}」的连接，有：${names.join('、')}`,
            EXIT.USAGE
        );
    }
    return [found, sections.get(found)!];
};

export const iniBool = (value: string | undefined, key: string) => {
    if (value === undefined || value === '') return undefined;
    const v = value.toLowerCase();
    if (['true', 'yes', '1', 'on', '是'].includes(v)) return true;
    if (['false', 'no', '0', 'off', '否'].includes(v)) return false;
    throw new CliError(`${key} 只能是 true 或 false`, EXIT.USAGE);
};
