import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
    grantStillValid,
} = require('../../../../electron/connection-guard.cjs');

const granted = {
    env: 'test',
    readOnly: true,
    host: 'Db.Example.com',
    port: 5432,
    user: 'risk',
    database: 'risk',
};

describe('connection grants', () => {
    it('stay valid while the connection is unchanged or stricter', () => {
        expect(grantStillValid(granted, { ...granted })).toBe(true);
        expect(
            grantStillValid(granted, {
                ...granted,
                host: ' db.example.com ',
                port: '5432',
            })
        ).toBe(true);
        expect(grantStillValid(granted, { ...granted, env: 'prod' })).toBe(
            true
        );
        expect(
            grantStillValid(
                { ...granted, readOnly: false },
                { ...granted, readOnly: true }
            )
        ).toBe(true);
    });

    it('stop applying when the file is edited to be less strict', () => {
        expect(grantStillValid(granted, { ...granted, env: 'dev' })).toBe(
            false
        );
        expect(grantStillValid(granted, { ...granted, readOnly: false })).toBe(
            false
        );
        expect(grantStillValid(granted, { ...granted, env: 'evil' })).toBe(
            false
        );
    });

    it('stop applying when the connection points elsewhere', () => {
        for (const patch of [
            { host: 'attacker.example.com' },
            { port: 15432 },
            { user: 'postgres' },
            { database: 'other' },
        ]) {
            expect(grantStillValid(granted, { ...granted, ...patch })).toBe(
                false
            );
        }
    });
});
