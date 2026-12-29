export const EXIT = {
    OK: 0,
    ERROR: 1,
    /** 命令或参数写错 */
    USAGE: 2,
    /** 连接没有授权、生产库写入等被拒绝 */
    DENIED: 3,
} as const;

export class CliError extends Error {
    constructor(
        message: string,
        readonly code: number = EXIT.ERROR
    ) {
        super(message);
    }
}

export interface CliOptionDef {
    name: string;
    /** 取值的占位说明；没有时是开关，不带值。 */
    value?: string;
    description: string;
    choices?: string[];
}

export interface ParsedArgs {
    positionals: string[];
    options: Record<string, string | true>;
}

const PASSWORD_OPTION = /^(password|passwd|pwd|pass|secret)$/i;
const TOKEN_OPTION = /^(token|api-key|access-token|bearer)$/i;

/** 按选项定义解析参数：支持 `--name value`、`--name=value` 和开关。 */
export const parseArgs = (argv: string[], defs: CliOptionDef[]): ParsedArgs => {
    const byName = new Map(defs.map((d) => [d.name, d]));
    const positionals: string[] = [];
    const options: Record<string, string | true> = {};
    for (let i = 0; i < argv.length; i++) {
        const token = argv[i];
        if (token === '--') {
            positionals.push(...argv.slice(i + 1));
            break;
        }
        if (!token.startsWith('--') || token === '-') {
            positionals.push(token);
            continue;
        }
        const eq = token.indexOf('=');
        const name = token.slice(2, eq < 0 ? undefined : eq);
        const def = byName.get(name);
        if (!def && TOKEN_OPTION.test(name)) {
            throw new CliError(
                `不支持用参数传访问令牌（--${name}），参数会留在命令历史和进程列表里。请用 --token-file 或环境变量 DBDRAFT_MCP_TOKEN`,
                EXIT.USAGE
            );
        }
        if (!def && PASSWORD_OPTION.test(name)) {
            throw new CliError(
                `不支持用参数传密码（--${name}）。密码在 DBDraft 的连接设置里填写，或在 conn add、new --conn-file 时于终端里输入`,
                EXIT.USAGE
            );
        }
        if (!def) throw new CliError(`不认识的选项：--${name}`, EXIT.USAGE);
        if (!def.value) {
            if (eq >= 0) {
                throw new CliError(`--${name} 不需要取值`, EXIT.USAGE);
            }
            options[name] = true;
            continue;
        }
        const value = eq >= 0 ? token.slice(eq + 1) : argv[++i];
        if (value === undefined || (eq < 0 && value.startsWith('--'))) {
            throw new CliError(`--${name} 需要取值：${def.value}`, EXIT.USAGE);
        }
        if (def.choices && !def.choices.includes(value)) {
            throw new CliError(
                `--${name} 只能是 ${def.choices.join('、')}`,
                EXIT.USAGE
            );
        }
        options[name] = value;
    }
    return { positionals, options };
};
