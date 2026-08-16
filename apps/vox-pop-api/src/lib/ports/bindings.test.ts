import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Wave 1 binding switch.
 *
 * This is the one piece of Phase C that no other test covers, and the piece
 * that decides — on every call, in production — which database the BFF is
 * talking to. The adapter tests prove each implementation works; these prove the
 * right one is reached.
 *
 * The selection is read **per call**, not at import. That is not an
 * implementation detail: it is what makes cutover and rollback a
 * `gcloud run services update` rather than a redeploy, and the "changing the
 * variable changes the destination without re-importing" case below is the
 * assertion that would fail if someone hoisted the choice to module scope for
 * tidiness.
 */

const firebase = {
    registerFcmToken: vi.fn(async () => {}),
    disableFcmToken: vi.fn(async () => {}),
    isFcmTokenRegistered: vi.fn(async () => false),
};
const postgres = {
    registerFcmToken: vi.fn(async () => {}),
    disableFcmToken: vi.fn(async () => {}),
    isFcmTokenRegistered: vi.fn(async () => true),
};

vi.mock('../../adapters/outbound/firebase/fcm-token-store.js', () => firebase);
vi.mock('../../adapters/outbound/postgres/fcm-token-store.js', () => postgres);

process.env.LOG_LEVEL = 'silent';

const { selectedStore, registerFcmToken } = await import('./bindings.js');

const VALID_URL = 'postgresql://u:p@ep-x-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require';

beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.DATABASE_URL;
});

afterEach(() => {
    delete process.env.DATABASE_URL;
});

describe('selectedStore', () => {
    it('is firebase when DATABASE_URL is unset — the normal local-dev state', () => {
        expect(selectedStore()).toBe('firebase');
    });

    it('is postgres when DATABASE_URL is a valid connection string', () => {
        process.env.DATABASE_URL = VALID_URL;
        expect(selectedStore()).toBe('postgres');
    });

    /**
     * A malformed value must not silently select Postgres and then fail on every
     * query. `isNeonConfigured()` validates the shape, so a bare hostname —
     * the classic paste out of the Neon console — falls back rather than
     * half-cutting-over.
     */
    it('falls back to firebase for a malformed DATABASE_URL', () => {
        process.env.DATABASE_URL = 'ep-x-pooler.us-east-1.aws.neon.tech';
        expect(selectedStore()).toBe('firebase');
    });

    it('falls back to firebase for an empty DATABASE_URL, as an unmounted secret would be', () => {
        process.env.DATABASE_URL = '';
        expect(selectedStore()).toBe('firebase');
    });
});

describe('delegation', () => {
    it('routes to the Firebase binding when unconfigured', async () => {
        await registerFcmToken('u-1', 'tok');

        expect(firebase.registerFcmToken).toHaveBeenCalledWith('u-1', 'tok');
        expect(postgres.registerFcmToken).not.toHaveBeenCalled();
    });

    it('routes to the Postgres binding when configured', async () => {
        process.env.DATABASE_URL = VALID_URL;

        await registerFcmToken('u-1', 'tok');

        expect(postgres.registerFcmToken).toHaveBeenCalledWith('u-1', 'tok');
        expect(firebase.registerFcmToken).not.toHaveBeenCalled();
    });

    /**
     * The per-call read, stated as a test. Both calls go through one already-
     * imported module; only the environment changes between them. Hoist the
     * selection to module scope and this is the test that fails.
     */
    it('changes destination mid-process when the variable changes', async () => {
        await registerFcmToken('u-1', 'before');
        process.env.DATABASE_URL = VALID_URL;
        await registerFcmToken('u-1', 'after');

        expect(firebase.registerFcmToken).toHaveBeenCalledWith('u-1', 'before');
        expect(postgres.registerFcmToken).toHaveBeenCalledWith('u-1', 'after');
    });
});
