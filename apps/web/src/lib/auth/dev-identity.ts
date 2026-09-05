import 'server-only';
import { resolveSystemAuthToken } from '@vox-pop/bff-client/system-auth-token';

/**
 * The BFF call behind the two dev login shortcuts (`/api/auth/dev-login` and
 * `/api/auth/e2e-login`).
 *
 * Both routes used to do this work themselves, through
 * `apps/web/src/lib/firebase/admin.ts` — a Firebase Admin SDK handle inside a
 * tier specified as a pure HTTP client of the BFF (CLAUDE.md § apps/web → BFF
 * Bridge). That module is gone; this file is what replaced it, and an ESLint
 * rule now bans `firebase-admin` across the whole of `apps/web/src` with no
 * route exemptions. See `docs/tech-debt.md` § Drift #8.
 *
 * ## Why a separate helper rather than `server-login.ts`
 *
 * `server-login.ts` has a `systemPost` that does exactly this, and it stays
 * private there on purpose: that module is imported by `middleware.ts` and must
 * stay Edge-compatible, which constrains what it may ever reach for. This is
 * Node-only route code with no such constraint, and giving the dev path its own
 * caller keeps the two lifetimes independent — this file is deletable the day
 * the dev shortcut is, and that one is not.
 */

const SYSTEM_CALL_TIMEOUT_MS = 5_000;

export interface DevUserFixture {
    uid: string;
    /**
     * Omit to provision the **unonboarded** state: a `users/{uid}` document
     * whose `handle` is `''`, which is what the BFF's own signin path creates
     * on first sight of a uid.
     *
     * That is what `e2e-login` wants — `(dashboard)/layout` sends a profile
     * with no handle to `/onboard`, and that redirect is the behaviour the
     * route-protection spec asserts. Passing a handle would complete the
     * onboarding and delete the thing under test.
     */
    handle?: string;
    displayName?: string;
    phoneNumber?: string;
    /**
     * A synthetic AT Protocol DID to link to the fixture.
     *
     * dev-login uses it to reach `/admin` locally. It has to be *stored* rather
     * than passed at mint time, because the BFF stopped accepting a
     * caller-supplied `did` — see `completeServerLogin` in `server-login.ts`.
     *
     * Backfilled onto an existing row when that row has no DID yet, so the
     * shortcut still works after `npm run dev:stack` has already seeded the
     * user. Never overwrites one.
     */
    blueskyDid?: string;
}

/**
 * Provision (or confirm) a dev fixture identity on the BFF.
 *
 * Throws on any failure. Both callers translate that into a 500 — there is no
 * useful degraded mode for a login shortcut, and a dev-login that half-succeeds
 * is worse than one that says so. The most likely cause by far is that the BFF
 * is not running, or is running without `VOXPOP_USE_EMULATOR`, in which case
 * the endpoint answers 404 by design.
 */
export async function ensureDevUser(fixture: DevUserFixture): Promise<void> {
    const base = process.env.VOXPOP_API_BASE_URL;
    const systemToken = resolveSystemAuthToken(['web']);

    if (!base || !systemToken) {
        throw new Error(
            'VOXPOP_API_BASE_URL and SYSTEM_AUTH_TOKEN must be set — run the stack with `npm run dev:stack`',
        );
    }

    const res = await fetch(`${base.replace(/\/$/, '')}/api/v1/system/dev/users`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${systemToken}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(fixture),
        signal: AbortSignal.timeout(SYSTEM_CALL_TIMEOUT_MS),
    });

    if (!res.ok) {
        const detail = await res.text().catch(() => '');
        throw new Error(
            `POST /api/v1/system/dev/users returned ${res.status}` +
                (res.status === 404
                    ? ' — the BFF is not in emulator mode (VOXPOP_USE_EMULATOR)'
                    : ` ${detail}`),
        );
    }
}
