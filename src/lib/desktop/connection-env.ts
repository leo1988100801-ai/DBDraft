export const CONNECTION_ENVS = ['dev', 'test', 'staging', 'prod'] as const;
export type ConnectionEnv = (typeof CONNECTION_ENVS)[number];

export const connectionEnvLabel: Record<ConnectionEnv, string> = {
    dev: '开发',
    test: '测试',
    staging: '预发',
    prod: '生产',
};

/** Tailwind classes for the badge and the card border of each environment. */
export const connectionEnvStyle: Record<
    ConnectionEnv,
    { badge: string; border: string }
> = {
    dev: { badge: 'bg-emerald-600 text-white', border: 'border-emerald-300' },
    test: { badge: 'bg-sky-600 text-white', border: 'border-sky-300' },
    staging: { badge: 'bg-amber-500 text-white', border: 'border-amber-300' },
    prod: { badge: 'bg-red-600 text-white', border: 'border-red-300' },
};

export const isConnectionEnv = (value: unknown): value is ConnectionEnv =>
    CONNECTION_ENVS.includes(value as ConnectionEnv);

/** Projects saved before 3.0 have no environment; guess it from the name. */
export const guessConnectionEnv = (name?: string): ConnectionEnv => {
    const n = name ?? '';
    if (/prod|prd|生产|正式|线上/i.test(n)) return 'prod';
    if (/stag|pre|uat|预发|预生产|灰度/i.test(n)) return 'staging';
    if (/test|qa|sit|测试/i.test(n)) return 'test';
    return 'dev';
};
