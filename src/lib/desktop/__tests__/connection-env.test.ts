import { describe, expect, it } from 'vitest';
import { guessConnectionEnv, isConnectionEnv } from '../connection-env';

describe('guessConnectionEnv', () => {
    it('reads the environment from the connection name', () => {
        expect(guessConnectionEnv('prod-主库')).toBe('prod');
        expect(guessConnectionEnv('线上只读')).toBe('prod');
        expect(guessConnectionEnv('UAT 环境')).toBe('staging');
        expect(guessConnectionEnv('预发')).toBe('staging');
        expect(guessConnectionEnv('pg-测试')).toBe('test');
        expect(guessConnectionEnv('qa01')).toBe('test');
        expect(guessConnectionEnv('本机')).toBe('dev');
        expect(guessConnectionEnv('')).toBe('dev');
    });

    it('prefers production when a name matches several', () => {
        expect(guessConnectionEnv('prod-test-copy')).toBe('prod');
    });
});

describe('isConnectionEnv', () => {
    it('accepts only known environments', () => {
        expect(isConnectionEnv('staging')).toBe(true);
        expect(isConnectionEnv('production')).toBe(false);
        expect(isConnectionEnv(undefined)).toBe(false);
    });
});
