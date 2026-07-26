import { Hono } from 'hono';
import { toProfileViewBasic } from 'shared/types/views';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { getUserProfileByHandle } from '../../outbound/firebase/user-profile-read.js';
import { organizationService } from '../../outbound/firebase/organization-service.js';

/**
 * GET /api/v1/resolve/:handle — public identity lookup over the unified handle
 * space (Stream 4 F7 G3).
 *
 * Ported off the retiring core-api's `resolve.ts` + `feedService.resolveHandle`.
 * Per Stance A (specs/archive/vox-pop-bff.md § "Identity ownership") the BFF owns the
 * client-facing identity surface: it resolves the USER half natively over its
 * own `handles`/`users` collections and composes the ORG half on top via the
 * (hosted) OrganizationService. Handle space is unified — `@name` may be a user
 * or an org slug — so it tries users first, then orgs.
 *
 * Public (no auth), rate-limited per `RATE_LIMITS.read`. The user case projects
 * to the PII-free basic shape (see `HandleResolutionSchema`), so nothing
 * sensitive crosses this anonymous boundary. Returns `{ success, data: null }`
 * (200) when the handle resolves to neither — same contract as core-api, so
 * apps/web's `getCachedHandleResolution` only swaps its base URL.
 */

const app = new Hono();

app.get('/:handle', rateLimit(RATE_LIMITS.read), async (c) => {
    const handle = c.req.param('handle');

    // Path-separator guard (defense-in-depth): a `/`-bearing handle must never
    // reach a Firestore `.doc(...)` on either the user OR the org lookup.
    // `getUserProfileByHandle` guards its own reads, but short-circuit here so
    // the org resolver below is never called with a path-shaped slug either.
    if (handle.includes('/')) return c.json({ success: true, data: null });

    const user = await getUserProfileByHandle(handle);
    if (user) {
        return c.json({ success: true, data: { type: 'user', profile: toProfileViewBasic(user) } });
    }

    const org = await organizationService.getOrganizationBySlug(handle);
    if (org) {
        return c.json({ success: true, data: { type: 'org', org } });
    }

    return c.json({ success: true, data: null });
});

export { app as resolveRoute };
