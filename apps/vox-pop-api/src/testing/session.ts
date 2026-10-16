import { vi } from 'vitest';
import { SESSION_AUDIENCES, type SessionAudience } from '@vox-pop/shared';
import type { VerifiedSession } from '../lib/identity/ports.js';

/**
 * A stand-in for `lib/auth/session-verifier.ts` whose tokens say who they are.
 *
 * ## Why a readable token instead of `mockResolvedValue({ uid })`
 *
 * Route tests used to mock `verifyToken` to resolve one fixed session and send
 * `Bearer t` on every request. The session lived in a `beforeEach`, far from
 * the request it applied to, so a test that changed it had to remember to put
 * it back, and a test that sent two users' requests could not.
 *
 * Here the identity rides in the token. `asUser('u-1')` (see `requests.ts`)
 * sends `Bearer test-session:creator:u-1`, and this verifier hands back exactly
 * that, so each request reads as the user it is for. Anything else — no
 * header, `Bearer t`, a real JWT — is rejected, which is the unauthenticated
 * path for free.
 *
 * `verifyToken` is still a `vi.fn`, so `mockRejectedValueOnce` and
 * `toHaveBeenCalled` work as before. The decoder is its original
 * implementation, so `vi.resetAllMocks()` puts it back rather than wiping it.
 *
 * ## Wiring it
 *
 * `vi.mock` is hoisted above the imports, so the factory can't name an
 * imported binding. It imports this module itself:
 *
 * ```typescript
 * vi.mock('../../../lib/auth/session-verifier.js', () => import('../../../testing/session.js').then((m) => m.sessionVerifierModule()));
 * ```
 *
 * This module must never import anything a route test mocks, or the factory
 * would run while its own import was still in flight.
 */

const PREFIX = 'test-session';

/** The bearer token `sessionVerifierModule()` resolves to `{ uid, audience }`. */
export function testSessionToken(uid: string, audience: SessionAudience = 'creator'): string {
    return `${PREFIX}:${audience}:${uid}`;
}

function isAudience(value: string): value is SessionAudience {
    return Object.hasOwn(SESSION_AUDIENCES, value);
}

async function verifyTestToken(token: string): Promise<VerifiedSession> {
    const [prefix, audience, ...rest] = token.split(':');
    // A uid may itself contain colons (`did:plc:…`), so rejoin the tail.
    const uid = rest.join(':');
    if (prefix !== PREFIX || !audience || !isAudience(audience) || !uid) {
        throw new Error('Token is not a test session token');
    }
    return { uid, audience };
}

/** The module shape `vi.mock('…/lib/auth/session-verifier.js', …)` returns. */
export function sessionVerifierModule() {
    return { sessionVerifier: { verifyToken: vi.fn(verifyTestToken) } };
}
