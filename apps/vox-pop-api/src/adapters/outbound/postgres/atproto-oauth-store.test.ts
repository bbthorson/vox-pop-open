import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * The three AT Proto OAuth stores.
 *
 * The properties worth pinning are the ones that are not round trips:
 *
 *  - **Expiry is enforced on read**, so an unswept expired row is still
 *    unusable. That ordering is what lets the sweep be best-effort.
 *  - **The handoff code is single-use**, and a *wrong verifier does not burn
 *    it* — the scheme-hijack case, where deleting would let an interceptor deny
 *    the legitimate app its sign-in.
 *  - **Sessions have no TTL** and must survive anything the sweep does.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const store = await import('./atproto-oauth-store.js');

beforeEach(async () => {
    await harness.reset();
    // The cast of users this file addresses. `0005_wave4_foreign_keys.sql`
    // makes "the uid owning this row has a profile" a database fact, which
    // is what production has always guaranteed — the identity writer creates
    // the row before anything can be written on that uid's behalf.
    await harness.seedUsers('u-1');
});
afterAll(() => harness.close());

/** Push a row's `created_at` backwards to step outside its TTL. */
async function age(table: string, seconds: number): Promise<void> {
    // Table names are literals from this file, never input.
    await harness.db.query(
        `UPDATE ${table} SET created_at = now() - ($1 || ' seconds')::interval`,
        [String(seconds)],
    );
}

describe('oauth state', () => {
    it('reports a missing key as missing', async () => {
        expect(await store.readOAuthState('nope')).toEqual({ status: 'missing' });
    });

    it('round-trips an opaque state value', async () => {
        // The shape belongs to `@atproto/oauth-client-node` and may change with
        // a library upgrade, so it must survive untouched.
        const state = { dpopKey: { kty: 'EC', crv: 'P-256', x: 'abc' }, iss: 'https://pds' };
        await store.writeOAuthState('k1', state);

        expect(await store.readOAuthState('k1')).toEqual({ status: 'found', state });
    });

    it('reports an expired state as expired and evicts it', async () => {
        await store.writeOAuthState('k1', { a: 1 });
        await age('atproto_oauth_states', 11 * 60);

        expect(await store.readOAuthState('k1')).toEqual({ status: 'expired' });

        const { rows } = await harness.db.query('SELECT 1 FROM atproto_oauth_states');
        expect(rows).toHaveLength(0);
    });

    it('restarts the TTL when a key is rewritten', async () => {
        await store.writeOAuthState('k1', { a: 1 });
        await age('atproto_oauth_states', 11 * 60);

        await store.writeOAuthState('k1', { a: 2 });

        expect(await store.readOAuthState('k1')).toEqual({ status: 'found', state: { a: 2 } });
    });

    it('deletes idempotently', async () => {
        await store.writeOAuthState('k1', { a: 1 });
        await expect(store.deleteOAuthState('k1')).resolves.toBeUndefined();
        await expect(store.deleteOAuthState('k1')).resolves.toBeUndefined();
        expect(await store.readOAuthState('k1')).toEqual({ status: 'missing' });
    });

    it('sweeps only what has expired', async () => {
        await store.writeOAuthState('old', { a: 1 });
        await age('atproto_oauth_states', 11 * 60);
        await store.writeOAuthState('fresh', { a: 2 });

        expect(await store.deleteExpiredOAuthStates()).toBe(1);
        expect(await store.readOAuthState('fresh')).toMatchObject({ status: 'found' });
    });

    it('refuses an expired state even when the sweep has not run', async () => {
        // The ordering that makes the sweep housekeeping rather than
        // correctness. A late or wedged sweep costs disk, never safety.
        await store.writeOAuthState('k1', { a: 1 });
        await age('atproto_oauth_states', 11 * 60);

        expect((await store.readOAuthState('k1')).status).toBe('expired');
    });
});

describe('oauth session', () => {
    it('returns null for an unknown key', async () => {
        expect(await store.readOAuthSession('did:plc:nobody')).toBeNull();
    });

    it('round-trips a ciphertext', async () => {
        await store.writeOAuthSession('did:plc:abc', 'ENCRYPTED');
        expect(await store.readOAuthSession('did:plc:abc')).toBe('ENCRYPTED');
    });

    it('overwrites on rewrite', async () => {
        await store.writeOAuthSession('did:plc:abc', 'ONE');
        await store.writeOAuthSession('did:plc:abc', 'TWO');
        expect(await store.readOAuthSession('did:plc:abc')).toBe('TWO');
    });

    it('deletes idempotently', async () => {
        await store.writeOAuthSession('did:plc:abc', 'ENCRYPTED');
        await store.deleteOAuthSession('did:plc:abc');
        await expect(store.deleteOAuthSession('did:plc:abc')).resolves.toBeUndefined();
        expect(await store.readOAuthSession('did:plc:abc')).toBeNull();
    });

    it('has no expiry — an old session is still readable', async () => {
        // Sessions are long-lived and the OAuth client refreshes them on
        // demand. Anything that expired them on a schedule would sign every
        // Bluesky user out, which is why this table has no `expires_at` and no
        // sweep function to pair with the other two.
        await store.writeOAuthSession('did:plc:abc', 'ENCRYPTED');
        await harness.db.query(
            `UPDATE atproto_oauth_sessions SET updated_at = now() - interval '400 days'`,
        );

        expect(await store.readOAuthSession('did:plc:abc')).toBe('ENCRYPTED');
    });
});

describe('handoff codes', () => {
    const entry = {
        uid: 'u-1',
        verifier: 'the-verifier',
        accessToken: 'access-jwt',
        accessExpiresAt: '2026-08-17T12:00:00.000Z',
        refreshToken: 'vpr_refresh',
        refreshExpiresAt: '2026-09-17T12:00:00.000Z',
    };

    it('returns null for an unknown code', async () => {
        expect(await store.consumeHandoffCode('nope', 'v')).toBeNull();
    });

    it('redeems once and returns the credential', async () => {
        await store.writeHandoffCode('code-1', entry);

        expect(await store.consumeHandoffCode('code-1', 'the-verifier')).toEqual({
            uid: 'u-1',
            accessToken: 'access-jwt',
            accessExpiresAt: '2026-08-17T12:00:00.000Z',
            refreshToken: 'vpr_refresh',
            refreshExpiresAt: '2026-09-17T12:00:00.000Z',
        });
    });

    it('is single-use — the second redemption gets nothing', async () => {
        await store.writeHandoffCode('code-1', entry);

        expect(await store.consumeHandoffCode('code-1', 'the-verifier')).not.toBeNull();
        expect(await store.consumeHandoffCode('code-1', 'the-verifier')).toBeNull();
    });

    it('preserves the ISO expiry strings byte-for-byte', async () => {
        // These are `text` columns rather than `timestamptz` on purpose: they
        // are handed to apps/mobile verbatim, and a timestamptz round trip
        // would reformat them into a different string the device then parses.
        await store.writeHandoffCode('code-1', entry);

        const got = await store.consumeHandoffCode('code-1', 'the-verifier');
        expect(got?.accessExpiresAt).toBe('2026-08-17T12:00:00.000Z');
        expect(got?.refreshExpiresAt).toBe('2026-09-17T12:00:00.000Z');
    });

    it('rejects a wrong verifier WITHOUT burning the code', async () => {
        // The scheme-hijack case: another app intercepted the deep link and is
        // presenting the code without the secret. Burning it here would let
        // that app deny the legitimate one its sign-in.
        await store.writeHandoffCode('code-1', entry);

        expect(await store.consumeHandoffCode('code-1', 'wrong-verifier')).toBeNull();

        // The real exchange still lands inside the TTL.
        expect(await store.consumeHandoffCode('code-1', 'the-verifier')).not.toBeNull();
    });

    it('rejects a verifier of a different length without throwing', async () => {
        // `timingSafeEqual` throws on length mismatch, so the length check has
        // to come first.
        await store.writeHandoffCode('code-1', entry);
        await expect(store.consumeHandoffCode('code-1', 'short')).resolves.toBeNull();
    });

    it('rejects an expired code and burns it', async () => {
        await store.writeHandoffCode('code-1', entry);
        await age('atproto_handoff_codes', 300);

        expect(await store.consumeHandoffCode('code-1', 'the-verifier')).toBeNull();

        const { rows } = await harness.db.query('SELECT 1 FROM atproto_handoff_codes');
        expect(rows).toHaveLength(0);
    });

    it('refuses an expired code even when the sweep has not run', async () => {
        await store.writeHandoffCode('code-1', entry);
        await age('atproto_handoff_codes', 300);
        expect(await store.consumeHandoffCode('code-1', 'the-verifier')).toBeNull();
    });

    it('sweeps only what has expired', async () => {
        await store.writeHandoffCode('old', entry);
        await age('atproto_handoff_codes', 300);
        await store.writeHandoffCode('fresh', entry);

        expect(await store.deleteExpiredHandoffCodes()).toBe(1);
        expect(await store.consumeHandoffCode('fresh', 'the-verifier')).not.toBeNull();
    });
});

describe('responder handoffs', () => {
    const entry = { uid: 'u-1', verifier: 'the-verifier' };

    it('redeems once, for the uid and nothing else', async () => {
        await store.writeResponderHandoff('code-1', entry);

        // A uid, not a credential: the BFF mints at redemption.
        expect(await store.consumeResponderHandoff('code-1', 'the-verifier')).toEqual({ uid: 'u-1' });
        expect(await store.consumeResponderHandoff('code-1', 'the-verifier')).toBeNull();
    });

    it('rejects a wrong verifier without burning the code', async () => {
        // Also the login-CSRF case: a code minted for someone else's account is
        // bound to their verifier, so this browser cannot be signed into it.
        await store.writeResponderHandoff('code-1', entry);

        expect(await store.consumeResponderHandoff('code-1', 'wrong-verifier')).toBeNull();
        expect(await store.consumeResponderHandoff('code-1', 'the-verifier')).not.toBeNull();
    });

    it('rejects an expired code and burns it', async () => {
        await store.writeResponderHandoff('code-1', entry);
        await age('atproto_responder_handoffs', 300);

        expect(await store.consumeResponderHandoff('code-1', 'the-verifier')).toBeNull();
        const { rows } = await harness.db.query('SELECT 1 FROM atproto_responder_handoffs');
        expect(rows).toHaveLength(0);
    });

    it('is a different store from the mobile one', async () => {
        // A mobile code must never redeem as a responder session, or the reverse.
        await store.writeHandoffCode('code-1', {
            ...entry,
            accessToken: 'a',
            accessExpiresAt: 'x',
            refreshToken: 'r',
            refreshExpiresAt: 'y',
        });
        expect(await store.consumeResponderHandoff('code-1', 'the-verifier')).toBeNull();
    });

    it('sweeps only what has expired', async () => {
        await store.writeResponderHandoff('old', entry);
        await age('atproto_responder_handoffs', 300);
        await store.writeResponderHandoff('fresh', entry);

        expect(await store.deleteExpiredResponderHandoffs()).toBe(1);
        expect(await store.consumeResponderHandoff('fresh', 'the-verifier')).not.toBeNull();
    });
});
