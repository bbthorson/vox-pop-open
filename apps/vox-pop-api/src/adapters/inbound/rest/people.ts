import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { EnrichedReplierSchema } from 'shared/types/views';
import { ANONYMOUS_REPLIER_UID } from 'shared/types/records';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { listPeople } from '../../outbound/firebase/people-projection.js';
import { loadUserProfiles } from '../../outbound/firebase/user-profile-read.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

/**
 * People — the viewer's audience, mounted at `/api/v1/people` (Stream 4 F5).
 *
 *   GET /  — everyone who has replied to the viewer's prompts
 *
 * Replaces core-api's `GET /users/me/audience`, preserving the `EnrichedReplier`
 * response shape exactly so the existing People UI keeps working. What changed
 * is underneath: that endpoint recomputed the whole audience per request from
 * every prompt and every reply; this one reads a rollup maintained at write time
 * (`people-projection.ts`) and does a single batched profile join.
 *
 * Viewer-scoped by construction — the owner uid comes from the verified token,
 * so one user's audience (which carries **phone PII** for lite repliers) cannot
 * be requested for another. The endpoint core-api exposed needed an explicit
 * IDOR guard for its `orgId` param; this one has no such param to guard.
 *
 * Org-context scoping is deliberately NOT carried over. Orgs are deferred, the
 * old `?orgId=` path existed only to scope the recompute across an org's prompts,
 * and reintroducing it would mean an org-keyed projection nobody needs yet. When
 * orgs land, the rollup gains an owner dimension rather than the read gaining a
 * filter.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const listPeopleRoute = createRoute({
    method: 'get',
    path: '/',
    tags: ['People'],
    summary: "List the viewer's audience",
    description:
        "Everyone who has replied to the authenticated viewer's prompts, most recently active first, with all-time per-person rollups (totalReplies, firstReplyAt, lastReplyDate). Carries phone numbers for lite repliers — author-only data, scoped to the caller.",
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    responses: {
        200: jsonResponse(z.array(EnrichedReplierSchema), "The viewer's audience"),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(listPeopleRoute, async (c) => {
    const uid = c.get('viewerUid')!;

    const rollups = await listPeople(uid);
    if (rollups.length === 0) {
        return c.json({ success: true as const, data: [] }, 200);
    }

    // ONE batched read for every profile — never hydrate in a loop. This is the
    // N+1 the old recompute path fell into, and the reason the join lives here
    // rather than inside listPeople().
    const profiles = await loadUserProfiles(rollups.map((r) => r.personUid));

    const people = rollups.flatMap((r) => {
        const profile = profiles.get(r.personUid);

        if (!profile) {
            // The one no-profile identity we KEEP: a voicemail from a caller who
            // withheld caller ID, attributed to the shared `ANONYMOUS_REPLIER_UID`
            // sentinel, which has no `users/` doc by design. Synthesize a minimal
            // "Anonymous" row so the reply (whose count is already in the rollup)
            // stays visible instead of silently vanishing at hydration — no handle
            // and no phone, so the UI's `handle || 'Anonymous'` fallback applies.
            if (r.personUid === ANONYMOUS_REPLIER_UID) {
                return [
                    {
                        profile: { id: r.personUid },
                        totalReplies: r.totalReplies,
                        lastReplyDate: r.lastReplyAt,
                        firstReplyAt: r.firstReplyAt,
                    },
                ];
            }

            // Any OTHER missing profile is a real replier whose account was
            // deleted/deactivated — drop them, matching the old behaviour, which
            // could only surface people it could hydrate an author for.
            return [];
        }

        // `phoneNumber` is stored on the user doc but isn't part of the public
        // ProfileView contract — it's author-only data the old path lifted the
        // same way (`reply.author as ProfileViewBasic & { phoneNumber?: string }`).
        const withPhone = profile as typeof profile & { phoneNumber?: string };

        return [
            {
                profile: {
                    id: profile.id,
                    handle: profile.handle,
                    displayName: profile.displayName,
                    avatarUrl: profile.avatarUrl,
                    bio: profile.bio,
                    createdAt: profile.createdAt,
                },
                phoneNumber: withPhone.phoneNumber || undefined,
                totalReplies: r.totalReplies,
                lastReplyDate: r.lastReplyAt,
                firstReplyAt: r.firstReplyAt,
            },
        ];
    });

    return c.json({ success: true as const, data: people }, 200);
});

export { app as peopleRoute };
