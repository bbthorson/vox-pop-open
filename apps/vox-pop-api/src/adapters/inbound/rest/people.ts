import { OpenAPIHono, z } from '@hono/zod-openapi';
import { EnrichedReplierSchema } from 'shared/types/views';
import { ANONYMOUS_REPLIER_UID } from 'shared/types/records';
import { PersonNotesUpdateSchema, PersonMergeRequestSchema } from 'shared/api-codecs';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import {
    getLinkedDid,
    listPeople,
    loadUserProfiles,
    personEnrichmentsService,
    readAtprotoGraphCache,
} from '../../../lib/ports/bindings.js';
import { toReplierForOwner } from '../../../lib/contact-pii.js';
import { runAfterResponse } from '../../../lib/after-response.js';
import { refreshAtprotoGraph } from '../../../lib/atproto-follow-graph.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

/**
 * People — the viewer's audience, mounted at `/api/v1/people` (Stream 4 F5).
 *
 *   GET  /                     — everyone who has replied to the viewer's prompts
 *   GET  /merge-map            — viewer's primaryUid → aliases[] map
 *   GET  /{targetUid}/notes    — viewer's notes/tags/label for a person
 *   POST /{targetUid}/notes    — merge-write notes/tags/label
 *   POST /{targetUid}/merge    — declare another uid the same person
 *
 * The four enrichment routes were absorbed from the standalone
 * `apps/relationships` deployable. That service was never deployed and its
 * `NEXT_PUBLIC_RELATIONSHIPS_BASE_URL` was configured nowhere, so the
 * dashboard's calls resolved same-origin and 404'd silently. Folding them in
 * here removes an origin, a CORS allowlist and an env var from the critical
 * path — and puts every `/people` route behind the one API origin every client
 * already uses. Storage is unchanged (`enrichments/people/items/{viewer}_{target}`).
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

const listPeopleRoute = createAppRoute({
    method: 'get',
    path: '/',
    tags: ['People'],
    operationId: 'listPeople',
    summary: "List the viewer's audience",
    description:
        "Everyone who has replied to the authenticated viewer's prompts, most recently active first, with all-time per-person rollups (totalReplies, firstReplyAt, lastReplyDate). Carries phone numbers for phone-only repliers — author-only data, scoped to the caller. The phone number is omitted for any account that has a handle, so a number is never paired with a public identity.",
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
    //
    // The viewer's labels come from a single prefix query over their own
    // enrichment docs (same read `/merge-map` makes), joined in memory below.
    // Both reads are independent, so they go out together.
    const [profiles, viewerLabels, actorDid] = await Promise.all([
        loadUserProfiles(rollups.map((r) => r.personUid)),
        personEnrichmentsService.getDisplayNames(uid),
        getLinkedDid(uid),
    ]);

    const targetDids: string[] = [];
    for (const profile of profiles.values()) {
        if (profile.bluesky?.did) targetDids.push(profile.bluesky.did);
    }

    const graphCache = await readAtprotoGraphCache(actorDid ?? null, targetDids);
    if (
        graphCache.staleRelationshipDids.length > 0 ||
        graphCache.staleProfileDids.length > 0
    ) {
        runAfterResponse(
            c,
            refreshAtprotoGraph(
                actorDid ?? null,
                graphCache.staleRelationshipDids,
                graphCache.staleProfileDids,
            ),
        );
    }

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
                        viewerDisplayName: viewerLabels[r.personUid],
                    },
                ];
            }

            // Any OTHER missing profile is a real replier whose account was
            // deleted/deactivated — drop them, matching the old behaviour, which
            // could only surface people it could hydrate an author for.
            return [];
        }

        // `phoneNumber` is author-only data, and never beside a public identity:
        // for a replier with a handle it is dropped here (see `contact-pii.ts`).
        const { phoneNumber } = toReplierForOwner(profile);
        const did = profile.bluesky?.did;
        const atprotoRelationship = did ? graphCache.relationships.get(did) : undefined;
        const atprotoProfile = did ? graphCache.profiles.get(did) : undefined;

        return [
            {
                profile: {
                    id: profile.id,
                    handle: profile.handle,
                    displayName: profile.displayName,
                    avatarUrl: profile.avatarUrl,
                    bio: profile.bio,
                    createdAt: profile.createdAt,
                    // The atproto identity, when linked: the replier answered as it.
                    ...(profile.bluesky ? { bluesky: profile.bluesky } : {}),
                    ...(profile.phoneVerified === false ? { phoneVerified: false } : {}),
                },
                phoneNumber: phoneNumber || undefined,
                totalReplies: r.totalReplies,
                lastReplyDate: r.lastReplyAt,
                firstReplyAt: r.firstReplyAt,
                // Kept beside the profile rather than merged into it: the
                // viewer's label is their private annotation, not a fact about
                // the target's account.
                viewerDisplayName: viewerLabels[r.personUid],
                ...(atprotoRelationship ? { atprotoRelationship } : {}),
                ...(atprotoProfile ? { atprotoProfile } : {}),
            },
        ];
    });

    return c.json({ success: true as const, data: people }, 200);
});

// ---------------------------------------------------------------------------
// Per-viewer people enrichment — CRM notes/tags + identity merge.
//
// All viewer-scoped: the (viewer, target) pair keys the storage doc, so one
// creator's private notes about a person are unreachable from another's token.
// ---------------------------------------------------------------------------

const TargetUidParam = z.object({
    targetUid: z.string().min(1).openapi({
        param: { name: 'targetUid', in: 'path' },
        example: 'wKq3xY8fPzUeR2mN',
        description: 'The uid of the person the viewer is annotating.',
    }),
});

const PersonNotesSchema = z.object({
    notes: z.string(),
    tags: z.array(z.string()),
    /** The viewer's own label for this person; '' when unset. */
    displayName: z.string(),
});

// `/merge-map` is registered before the `/{targetUid}/*` routes. They don't
// actually collide (merge-map is a single segment; the others are two), but
// registering the static route first is the defensive ordering pattern.
const getMergeMapRoute = createAppRoute({
    method: 'get',
    path: '/merge-map',
    tags: ['People'],
    operationId: 'getPersonMergeMap',
    summary: "Get the viewer's identity-merge map",
    description:
        'Map of `primaryUid → aliases[]` for every person this viewer has merged. Clients apply the collapse over the un-merged people list; the canonical tier stays ignorant of this app-layer state.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    responses: {
        200: jsonResponse(z.record(z.string(), z.array(z.string())), 'The merge map'),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(getMergeMapRoute, async (c) => {
    const viewerUid = c.get('viewerUid')!;
    const mergeMap = await personEnrichmentsService.getMergeMap(viewerUid);
    return c.json({ success: true as const, data: mergeMap }, 200);
});

const getNotesRoute = createAppRoute({
    method: 'get',
    path: '/{targetUid}/notes',
    tags: ['People'],
    operationId: 'getPersonNotes',
    summary: "Get the viewer's notes, tags and label for a person",
    description:
        "Private, per-viewer CRM state. Returns empty defaults (`{ notes: '', tags: [], displayName: '' }`) rather than 404 when the viewer has never annotated this person — the UI relies on that.",
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: { params: TargetUidParam },
    responses: {
        200: jsonResponse(PersonNotesSchema, "The viewer's notes and tags"),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(getNotesRoute, async (c) => {
    const viewerUid = c.get('viewerUid')!;
    const { targetUid } = c.req.valid('param');
    const notes = await personEnrichmentsService.getNotes(viewerUid, targetUid);
    return c.json({ success: true as const, data: notes }, 200);
});

const setNotesRoute = createAppRoute({
    method: 'post',
    path: '/{targetUid}/notes',
    tags: ['People'],
    operationId: 'updatePersonNotes',
    summary: "Update the viewer's notes, tags and label for a person",
    description:
        'Merge-write: omitting `notes`, `tags` or `displayName` leaves that field untouched rather than clearing it, so the notes autosave, the tag editor and the name field can write independently. Send `displayName: ""` to clear the label.',
    // `burst` (20/min), not `write` (10/15min): every writer on this route is a
    // debounced autosave — notes, tags, and now the name field — and `write` is
    // keyed by IP, not uid (`rate-limit.ts`), so it is shared with every other
    // write the same client makes. Ordinary CRM editing exhausted it.
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.burst)] as const,
    request: {
        params: TargetUidParam,
        body: { content: { 'application/json': { schema: PersonNotesUpdateSchema } } },
    },
    responses: {
        200: jsonResponse(z.null(), 'Saved'),
        400: errorResponse('Invalid request'),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(setNotesRoute, async (c) => {
    const viewerUid = c.get('viewerUid')!;
    const { targetUid } = c.req.valid('param');
    const update = c.req.valid('json');
    await personEnrichmentsService.setNotes(viewerUid, targetUid, update);
    return c.json({ success: true as const, data: null }, 200);
});

const mergeRoute = createAppRoute({
    method: 'post',
    path: '/{targetUid}/merge',
    tags: ['People'],
    operationId: 'mergePerson',
    summary: 'Declare another uid to be the same person',
    description:
        'Viewer-scoped identity merge: records `alternateUid` as an alias of the target. Creator-side only — it does not propagate to the canonical tier. Merging a person into themselves is a 400.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        params: TargetUidParam,
        body: { content: { 'application/json': { schema: PersonMergeRequestSchema } } },
    },
    responses: {
        200: jsonResponse(z.null(), 'Merged'),
        400: errorResponse('Invalid request, or an attempted self-merge'),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(mergeRoute, async (c) => {
    const viewerUid = c.get('viewerUid')!;
    const { targetUid: primaryUid } = c.req.valid('param');
    const { alternateUid } = c.req.valid('json');
    // Self-merge throws ValidationError (→ 400 via the error handler).
    await personEnrichmentsService.merge(viewerUid, primaryUid, alternateUid);
    return c.json({ success: true as const, data: null }, 200);
});

export { app as peopleRoute };
