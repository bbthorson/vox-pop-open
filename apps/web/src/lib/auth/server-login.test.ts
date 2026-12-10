// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for the credential-issuing calls apps/web makes to the BFF.
 *
 * ## What these are really about
 *
 * These two services deploy separately — apps/web is a Cloudflare Worker built
 * from `master`, the BFF is a Cloud Run service — so at any moment during a
 * rollout one of them is running a different version of this wire contract.
 * That is ordinary, and the code has to survive it.
 *
 * It did not. Credential collapse renamed the mint response's fields
 * (`sessionJwt` → `accessToken`, `sessionExpiresAt` → `accessExpiresAt`) on both
 * sides in one commit; apps/web deployed first; and because the response was
 * cast rather than parsed, `accessToken` came back `undefined` on every login.
 * That `undefined` was written into the `__session` cookie as an empty string,
 * the login reported success, and the RSC gate then rejected the empty
 * credential and redirected to /login — with a perfectly good refresh token in
 * place, so `decideSession` never concluded "signed out" and the loop never
 * self-healed.
 *
 * The regression tests below are therefore not about Zod. They are about the
 * one property that was missing: **a response this build does not understand
 * must fail at the call, never become a cookie.**
 */

vi.mock('server-only', () => ({}));

import {
    completeServerLogin,
    refreshServerSession,
    ServerLoginError,
} from './server-login';

/** The current contract — what a BFF running this commit answers with. */
const NEW_SHAPE = {
    accessToken: 'header.payload.signature',
    accessExpiresAt: '2026-08-13T00:15:00.000Z',
    refreshToken: 'vpr_abc',
    refreshExpiresAt: '2026-08-18T00:00:00.000Z',
    audience: 'creator',
};

/**
 * The pre-collapse contract — what a BFF that has NOT been redeployed answers
 * with. Note `refreshToken` is present and valid in both shapes, which is
 * exactly why the hand-written `if (!session.refreshToken)` guard did not catch
 * the mismatch: it checked the one field the rename did not touch.
 */
const OLD_SHAPE = {
    sessionJwt: 'header.payload.signature',
    sessionExpiresAt: '2026-08-13T00:15:00.000Z',
    refreshToken: 'vpr_abc',
    refreshExpiresAt: '2026-08-18T00:00:00.000Z',
};

function mockBffResponse(data: unknown) {
    vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data }),
            text: async () => '',
        }),
    );
}

beforeEach(() => {
    vi.stubEnv('VOXPOP_API_BASE_URL', 'https://api.test');
    vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', 'system-token-that-is-long-enough-32');
});

describe('completeServerLogin', () => {
    it('returns the credential set when the BFF speaks the current contract', async () => {
        mockBffResponse(NEW_SHAPE);

        await expect(completeServerLogin('uid-1')).resolves.toEqual({
            sessionJwt: 'header.payload.signature',
            accessExpiresAt: '2026-08-13T00:15:00.000Z',
            refreshToken: 'vpr_abc',
        });
    });

    it('refuses a pre-collapse response instead of minting an empty session', async () => {
        mockBffResponse(OLD_SHAPE);

        // The failure that matters is that it IS a failure. Before the shape
        // check this resolved happily with `sessionJwt: undefined`, and the
        // caller wrote that into a cookie.
        await expect(completeServerLogin('uid-1')).rejects.toBeInstanceOf(ServerLoginError);
    });

    it('reports the refusal as session_mint_failed, so /login can show it', async () => {
        mockBffResponse(OLD_SHAPE);

        // The AT Protocol callback turns `reason` into `?error=atproto_<reason>`,
        // which is the difference between "sign-in error, please try again" and
        // a silent bounce back to the login page.
        await expect(completeServerLogin('uid-1')).rejects.toMatchObject({
            reason: 'session_mint_failed',
        });
    });

    // The BFF refuses an account that may not sign in with a 403 and a code.
    // Each gets its own reason, so /login can say "contact support" instead of
    // "try again", which would never help.
    it.each([
        ['account_disabled', 'account_disabled'],
        ['account_deactivated', 'account_deactivated'],
    ])('reports a 403 %s as reason %s', async (code, reason) => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: false,
                status: 403,
                json: async () => ({}),
                text: async () => JSON.stringify({ success: false, error: { message: 'refused', code }, requestId: 'r' }),
            }),
        );

        await expect(completeServerLogin('uid-1')).rejects.toMatchObject({ reason });
    });

    it('never lets an empty access token through', async () => {
        mockBffResponse({ ...NEW_SHAPE, accessToken: '' });

        await expect(completeServerLogin('uid-1')).rejects.toBeInstanceOf(ServerLoginError);
    });

    it('still rejects a creator session that carries no refresh token', async () => {
        const { refreshToken: _r, refreshExpiresAt: _e, ...noRefresh } = NEW_SHAPE;
        void _r;
        void _e;
        mockBffResponse(noRefresh);

        // A creator with no way to renew dies silently in 15 minutes. This guard
        // predates the shape check and is kept: the schema allows a missing
        // refresh token because responders have none, so the tier-specific
        // requirement stays a caller's check.
        await expect(completeServerLogin('uid-1')).rejects.toMatchObject({
            reason: 'session_mint_failed',
        });
    });

    it('does not log credential values when it refuses a response', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        mockBffResponse(OLD_SHAPE);

        await expect(completeServerLogin('uid-1')).rejects.toThrow();

        const logged = JSON.stringify(consoleError.mock.calls);
        expect(logged).toContain('sessionJwt'); // the field NAME is useful
        expect(logged).not.toContain(OLD_SHAPE.sessionJwt); // the VALUE is not
        expect(logged).not.toContain(OLD_SHAPE.refreshToken);
    });
});

describe('refreshServerSession', () => {
    it('returns the renewed pair when the BFF speaks the current contract', async () => {
        mockBffResponse(NEW_SHAPE);

        await expect(refreshServerSession('vpr_old')).resolves.toMatchObject({
            ok: true,
            pair: {
                accessToken: 'header.payload.signature',
                refreshToken: 'vpr_abc',
            },
        });
    });

    it('returns transient failure on a pre-collapse response rather than a half-empty pair', async () => {
        mockBffResponse(OLD_SHAPE);

        await expect(refreshServerSession('vpr_old')).resolves.toEqual({
            ok: false,
            reason: 'transient',
        });
    });

    it('returns rejected when the BFF responds with 401', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(
                new Response(JSON.stringify({ error: { code: 'INVALID_TOKEN' } }), { status: 401 }),
            ),
        );

        await expect(refreshServerSession('vpr_dead')).resolves.toEqual({
            ok: false,
            reason: 'rejected',
        });
    });

    it('returns transient when the BFF responds with 503', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(new Response('Service Unavailable', { status: 503 })),
        );

        await expect(refreshServerSession('vpr_live')).resolves.toEqual({
            ok: false,
            reason: 'transient',
        });
    });
});
