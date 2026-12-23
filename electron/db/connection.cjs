const CONNECT_TIMEOUT_MS = 15000;
const QUERY_TIMEOUT_MS = 300000;
// 查询结果最多读取的行数，超过时停止并提示。
const MAX_RESULT_ROWS = 500000;

// 粘贴来的主机地址常带空格、换行或零宽字符，会导致域名解析失败（ENOTFOUND）。
const invisible = /[\s\u200b-\u200d\u2060\ufeff]/g;

// SQLite 的 host 是数据库文件路径：只去掉首尾空白和“复制为路径”带上的引号。
function normalizeConnection(connection, databaseType) {
    if (databaseType === 'sqlite') {
        const file = String(connection?.host ?? '')
            .replace(/^[\s\u200b-\u200d\u2060\ufeff"]+/, '')
            .replace(/[\s\u200b-\u200d\u2060\ufeff"]+$/, '');
        return { ...connection, host: file, port: undefined };
    }
    const raw = String(connection?.host ?? '').replace(invisible, '');
    // Oracle 的完整连接描述符（以“(”开头）原样保留。
    const host =
        databaseType === 'oracle' && raw.trim().startsWith('(')
            ? raw.trim()
            : raw.replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '');
    return {
        ...connection,
        host,
        user: connection?.user?.trim(),
        database: connection?.database?.trim(),
        port: Number(String(connection?.port ?? '').trim()) || undefined,
    };
}

function assertTarget(connection, databaseType) {
    if (connection.host) return;
    throw new Error(
        databaseType === 'sqlite' ? '请选择数据库文件' : '请填写主机地址'
    );
}

// 各数据库表示“用户名或密码不对”的错误码和提示各不相同；pg_hba 之类的拒绝不算。
const AUTH_FAILED = '用户名或密码错误';
const authCodes = new Set([
    '28P01',
    'ER_ACCESS_DENIED_ERROR',
    'ER_ACCESS_DENIED_NO_PASSWORD_ERROR',
    '516',
    '194',
]);
const authTypes = new Set(['AUTHENTICATION_FAILED', 'REQUIRED_PASSWORD']);
const authMessages =
    /password authentication failed|client password must be a string|access denied for user|authentication failed|password is incorrect|no password supplied|^login failed for user|^ORA-0(1017|1005):/i;

function isAuthFailure(error) {
    return (
        authCodes.has(String(error?.code ?? '')) ||
        authTypes.has(error?.type) ||
        authMessages.test(String(error?.message ?? ''))
    );
}

// 界面按开头的“用户名或密码错误”识别，弹出填写密码。
function explainAuthError(error) {
    if (!isAuthFailure(error) || error?.code === 'DB_AUTH_FAILED') return error;
    const wrapped = new Error(
        `${AUTH_FAILED}，请重新填写密码。\n（原始错误：${error.message}）`
    );
    wrapped.code = 'DB_AUTH_FAILED';
    return wrapped;
}

function explainNetworkError(error, connection) {
    if (isAuthFailure(error)) return explainAuthError(error);
    const target = `${connection.host}${connection.port ? ':' + connection.port : ''}`;
    const hints = {
        ENOTFOUND: `找不到主机 ${connection.host}（域名解析失败）。请检查地址是否写错；如果是内网地址，需要先连上 VPN 或公司网络。`,
        EAI_AGAIN: `暂时无法解析主机 ${connection.host}，请检查网络/DNS 后重试。`,
        ECONNREFUSED: `${target} 拒绝连接，请检查端口是否正确、数据库是否允许外部访问。`,
        ETIMEDOUT: `连接 ${target} 超时。常见原因：本机 IP 不在数据库白名单里，或需要 VPN。`,
        ECONNRESET: `与 ${target} 的连接被断开，可能需要开启/关闭 SSL，或被防火墙拦截。`,
    };
    const hint = hints[error?.code];
    if (!hint) return error;
    const wrapped = new Error(`${hint}\n（原始错误：${error.message}）`);
    wrapped.code = error.code;
    return wrapped;
}

module.exports = {
    CONNECT_TIMEOUT_MS,
    QUERY_TIMEOUT_MS,
    MAX_RESULT_ROWS,
    normalizeConnection,
    assertTarget,
    explainNetworkError,
    explainAuthError,
    isAuthFailure,
};
