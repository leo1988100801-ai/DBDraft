const ENVS = ['dev', 'test', 'staging', 'prod'];
const ENV_RANK = { dev: 0, test: 1, staging: 2, prod: 3 };

// 跳板机写成“用户@主机:端口”；可以是连接里的设置，也可以是已经写好的文字。
function sshText(ssh) {
    if (typeof ssh === 'string') return ssh.trim().toLowerCase();
    const host = String(ssh?.host ?? '').trim();
    if (!host) return '';
    const port = Number(String(ssh.port ?? '').trim()) || 22;
    return `${String(ssh.user ?? '').trim()}@${host}:${port}`.toLowerCase();
}

/** What a grant is checked against: where it points and how strict it is. */
function normalizeGuard(guard) {
    return {
        ssh: sshText(guard?.ssh),
        env: ENVS.includes(guard?.env) ? guard.env : 'dev',
        readOnly: guard?.readOnly === true,
        host: String(guard?.host ?? '')
            .trim()
            .toLowerCase(),
        port: String(guard?.port ?? '').trim(),
        user: String(guard?.user ?? '').trim(),
        database: String(guard?.database ?? '').trim(),
    };
}

/**
 * A grant stops applying once the project file is edited to point elsewhere
 * or to be less strict than when the grant was given in the UI.
 */
function grantStillValid(granted, current) {
    const g = normalizeGuard(granted);
    const c = normalizeGuard(current);
    return (
        ENV_RANK[c.env] >= ENV_RANK[g.env] &&
        (c.readOnly || !g.readOnly) &&
        c.host === g.host &&
        c.port === g.port &&
        c.user === g.user &&
        c.database === g.database &&
        c.ssh === g.ssh
    );
}

const MAX_SAMPLE_ROWS = 50;
const MAX_EXCLUDED = 100;
const MAX_PATTERN = 128;

// AI 使用连接时的选项：发给模型的样本行数（0 为不发送行数据）、不发送的列、只读查询自动执行。
function normalizeAiOptions(raw, guard) {
    const rows = Math.trunc(Number(raw?.sampleRows));
    const excluded = Array.isArray(raw?.excludeColumns)
        ? raw.excludeColumns
              .map((c) => String(c ?? '').trim())
              .filter((c) => c && c.length <= MAX_PATTERN)
        : [];
    return {
        sampleRows:
            Number.isFinite(rows) && rows > 0
                ? Math.min(rows, MAX_SAMPLE_ROWS)
                : 0,
        excludeColumns: [...new Set(excluded)].slice(0, MAX_EXCLUDED),
        // 生产连接不允许自动执行。
        autoRun: raw?.autoRun === true && normalizeGuard(guard).env !== 'prod',
    };
}

module.exports = {
    normalizeGuard,
    grantStillValid,
    normalizeAiOptions,
    MAX_SAMPLE_ROWS,
};
