const ENVS = ['dev', 'test', 'staging', 'prod'];
const ENV_RANK = { dev: 0, test: 1, staging: 2, prod: 3 };

/** What a grant is checked against: where it points and how strict it is. */
function normalizeGuard(guard) {
    return {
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
        c.database === g.database
    );
}

module.exports = { normalizeGuard, grantStillValid };
