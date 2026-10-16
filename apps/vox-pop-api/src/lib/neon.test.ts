import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NeonNotConfiguredError, getSql, isNeonConfigured, resetNeonForTests } from './neon.js';

/**
 * Config-only tests. Nothing here opens a connection — `neon()` and `new Pool()`
 * are both lazy about the network, which is what lets the whole configuration
 * surface be tested without a database.
 *
 * The password-redaction case is the one that actually earns its keep: Zod's
 * default failure message quotes the offending value, and the offending value
 * here is a connection string with credentials in it.
 */

const VALID = 'postgresql://user:pw@ep-cool-name-123456-pooler.us-east-2.aws.neon.tech/voxpop?sslmode=require';

describe('neon config', () => {
    beforeEach(() => {
        resetNeonForTests();
        vi.stubEnv('DATABASE_URL', undefined);
    });

    afterEach(() => {
        resetNeonForTests();
    });

    describe('isNeonConfigured', () => {
        it('is false when DATABASE_URL is unset', () => {
            expect(isNeonConfigured()).toBe(false);
        });

        it('is false when DATABASE_URL is set but not a postgres URI', () => {
            vi.stubEnv('DATABASE_URL', 'ep-cool-name-123456.us-east-2.aws.neon.tech');
            expect(isNeonConfigured()).toBe(false);
        });

        it('is true for a well-formed connection string', () => {
            vi.stubEnv('DATABASE_URL', VALID);
            expect(isNeonConfigured()).toBe(true);
        });

        it('accepts the postgres:// spelling as well as postgresql://', () => {
            vi.stubEnv('DATABASE_URL', VALID.replace('postgresql://', 'postgres://'));
            expect(isNeonConfigured()).toBe(true);
        });
    });

    describe('getSql', () => {
        it('throws a typed error when DATABASE_URL is unset, rather than connecting to nothing', () => {
            expect(() => getSql()).toThrow(NeonNotConfiguredError);
            expect(() => getSql()).toThrow(/DATABASE_URL is not set/);
        });

        it('throws when DATABASE_URL is set but empty', () => {
            vi.stubEnv('DATABASE_URL', '   ');
            expect(() => getSql()).toThrow(NeonNotConfiguredError);
        });

        it('rejects a URI on a scheme this service has no driver for', () => {
            vi.stubEnv('DATABASE_URL', 'https://ep-cool-name-123456.us-east-2.aws.neon.tech/voxpop');
            expect(() => getSql()).toThrow(/must be a postgres:\/\/, postgresql:\/\/ or pglite:\/\/ URI/);
        });

        it('accepts pglite://, which selects the local in-process driver', () => {
            // Added when the Firebase adapters were deleted and `dev:stack` lost
            // the datastore it ran on. A scheme rather than a second variable —
            // see the note in neon.ts on why one variable, one meaning.
            vi.stubEnv('DATABASE_URL', 'pglite://./.pglite/dev');
            expect(() => getSql()).not.toThrow();
        });

        /**
         * The reason `readConnectionString` maps Zod issues by hand instead of
         * letting the ZodError stringify itself.
         */
        it('never puts the connection string — or its password — in the error message', () => {
            vi.stubEnv('DATABASE_URL', 'mysql://user:hunter2@somewhere/db');
            let message = '';
            try {
                getSql();
            } catch (e) {
                message = (e as Error).message;
            }
            expect(message).not.toContain('hunter2');
            expect(message).not.toContain('mysql://user');
        });

        it('returns a tagged-template query function for a valid string', () => {
            vi.stubEnv('DATABASE_URL', VALID);
            expect(typeof getSql()).toBe('function');
        });

        it('memoizes, so a mid-process env change does not silently repoint the database', () => {
            vi.stubEnv('DATABASE_URL', VALID);
            const first = getSql();
            vi.stubEnv('DATABASE_URL', VALID.replace('/voxpop', '/other'));
            expect(getSql()).toBe(first);
        });

        it('re-reads after resetNeonForTests', () => {
            vi.stubEnv('DATABASE_URL', VALID);
            const first = getSql();
            resetNeonForTests();
            expect(getSql()).not.toBe(first);
        });
    });
});
