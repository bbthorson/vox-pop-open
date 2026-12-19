import logger from '@vox-pop/bff-client/logger';
import { bffAuthStore } from './auth';
import { MOBILE_DEEP_LINK, deepLinkRedirect } from './mobile-handoff';

/**
 * Makes `GET /api/v1/atproto/callback/mobile` safe to hit more than once.
 *
 * ## Why
 *
 * The OAuth client deletes a sign-in's stored state on the **first** callback
 * that names it, before anything else happens. A second request with the same
 * `state` therefore fails with "Unknown authorization session" (`state_unknown`)
 * even though the first one may have signed the person in.
 *
 * Only the mobile callback is exposed to that. Its answer is a 302 to
 * `voxpop://`, an external scheme, so the in-app browser's page is never
 * replaced the way an https redirect replaces it. When the browser re-requests
 * the URL, or drops the first hand-off to the app and loads the page again, the
 * app sees only the second answer: an error, for a sign-in that worked.
 *
 * ## How
 *
 * Each callback is keyed by a hash of its `state` in the BFF's state store (the
 * same ten-minute store the OAuth flow uses). The first request claims the key,
 * runs the sign-in, and records the deep link it answered with. A repeat:
 *
 *   - replays that deep link, so the app gets the same one-time code;
 *   - waits briefly when the first request is still running;
 *   - otherwise answers `state_reused`, so a double hit is named as one.
 *
 * Replaying the code is safe for the same reason sending it once is: it is
 * redeemable only with the app's `verifier`, which never travels over the deep
 * link, and only once.
 *
 * Best-effort throughout. If the store cannot be reached, the callback runs as
 * it would have without this.
 */

const KEY_PREFIX = 'mobile-callback:';
/** How long a repeat waits for the first request to finish. */
const WAIT_FOR_FIRST_MS = 6_000;
const POLL_MS = 250;
/** Matches the BFF store's own TTL, which is what actually applies. */
const RECORD_TTL_SECONDS = 600;

type Recorded = { status: 'pending' } | { status: 'done'; location: string };

async function keyFor(state: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(state));
    const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    return `${KEY_PREFIX}${hex}`;
}

function parseRecorded(raw: string | undefined): Recorded | undefined {
    if (!raw) return undefined;
    try {
        const value: unknown = JSON.parse(raw);
        if (typeof value !== 'object' || value === null) return undefined;
        const { status, location } = value as { status?: unknown; location?: unknown };
        if (status === 'pending') return { status: 'pending' };
        if (status === 'done' && typeof location === 'string' && location.startsWith(`${MOBILE_DEEP_LINK}?`)) {
            return { status: 'done', location };
        }
        return undefined;
    } catch {
        return undefined;
    }
}

function replay(location: string): Response {
    return new Response(null, { status: 302, headers: { Location: location, 'Cache-Control': 'no-store' } });
}

/**
 * Run `complete` for the first request naming this `state`, and replay its
 * answer for any repeat. `state` absent: nothing to key on, so just run it.
 */
export async function withCallbackReplay(
    state: string | null,
    complete: () => Promise<Response>,
    /** Tests only: how long a repeat waits, and how often it looks. */
    timing: { waitMs: number; pollMs: number } = { waitMs: WAIT_FOR_FIRST_MS, pollMs: POLL_MS },
): Promise<Response> {
    if (!state) return complete();

    const store = bffAuthStore();
    let key: string;
    let prior: Recorded | undefined;
    try {
        key = await keyFor(state);
        prior = parseRecorded(await store.get(key));
    } catch (err) {
        logger.warn({ err }, '[AT Proto] mobile callback replay unavailable; running once');
        return complete();
    }

    if (prior) {
        const deadline = Date.now() + timing.waitMs;
        while (prior?.status === 'pending' && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, timing.pollMs));
            prior = parseRecorded(await store.get(key).catch(() => undefined));
        }
        if (prior?.status === 'done') {
            logger.info('[AT Proto] mobile callback repeated; replaying the first answer');
            return replay(prior.location);
        }
        logger.warn('[AT Proto] mobile callback repeated before the first finished');
        return deepLinkRedirect({ error: 'state_reused' });
    }

    await store.set(key, JSON.stringify({ status: 'pending' }), RECORD_TTL_SECONDS).catch(() => undefined);
    const response = await complete();
    const location = response.headers.get('location');
    if (location?.startsWith(`${MOBILE_DEEP_LINK}?`)) {
        await store.set(key, JSON.stringify({ status: 'done', location }), RECORD_TTL_SECONDS).catch(() => undefined);
    }
    return response;
}
