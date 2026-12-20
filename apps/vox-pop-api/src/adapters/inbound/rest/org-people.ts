import type { OpenAPIHono } from '@hono/zod-openapi';
import { z } from '@hono/zod-openapi';
import { EnrichedReplierSchema } from 'shared/types/views';
import { ANONYMOUS_REPLIER_UID } from 'shared/types/records';
import { PersonNotesUpdateSchema } from 'shared/api-codecs';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import {
    getOrgGroup,
    getOrgPersonNotes,
    listOrgPeople,
    loadUserProfiles,
    organizationService,
    personEnrichmentsService,
    readAtprotoGraphCache,
    setOrgPersonNotes,
} from '../../../lib/ports/bindings.js';
import { runAfterResponse } from '../../../lib/after-response.js';
import { refreshAtprotoGraph } from '../../../lib/atproto-follow-graph.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse } from '../../../lib/openapi-envelopes.js';

/**
 * An organization's shared audience and its shared notes
 * (`specs/organizations.md` § 6, phases 3 and 4), registered on the
 * organizations router:
 *
 *   GET  /{orgId}/people                     — everyone who replied to the org's prompts
 *   GET  /{orgId}/people/{targetUid}/notes   — the org's notes and tags on a person
 *   POST /{orgId}/people/{targetUid}/notes   — merge-write them
 *
 * Every route is membership-gated: any member reads and writes. Path-scoped by
 * `orgId` rather than read from a session claim, because the session's
 * `currentOrg` claim is never re-minted on a switch.
 *
 * What stays personal:
 *   - **Phone numbers.** The personal list shows a phone-only replier's number
 *     to the prompt's author; an org list would show it to every member, for
 *     prompts other members recorded. No one decided that, so it is omitted.
 *   - **The display label** (`viewerDisplayName`). It is the viewer's own name
 *     for a person, so the org list carries each viewer's own labels.
 */

const OrgIdParam = z.object({ orgId: z.string().openapi({ param: { name: 'orgId', in: 'path' } }) });
const OrgTargetParams = z.object({
    orgId: z.string().openapi({ param: { name: 'orgId', in: 'path' } }),
    targetUid: z.string().min(1).openapi({ param: { name: 'targetUid', in: 'path' } }),
});

const OrgPersonNotesSchema = z.object({
    notes: z.string(),
    tags: z.array(z.string()),
    /** The member who wrote last. Absent until someone has written. */
    updatedBy: z.string().optional(),
    /** ISO time of the last write. */
    lastUpdated: z.string().optional(),
});

/** Notes and tags only: the display label is each member's own (see above). */
const OrgPersonNotesUpdateSchema = PersonNotesUpdateSchema.pick({ notes: true, tags: true });

const listOrgPeopleRoute = createAppRoute({
    method: 'get',
    path: '/{orgId}/people',
    tags: ['Organizations'],
    operationId: 'listOrganizationPeople',
    summary: "List an organization's audience",
    description:
        "Requires membership of `{orgId}`. Everyone who has replied to the organization's prompts, most recently " +
        'active first, with `memberReplies` breaking the count down by the member who recorded each prompt. ' +
        "Never carries phone numbers; `viewerDisplayName` is the caller's own label.",
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: { params: OrgIdParam },
    responses: {
        200: jsonResponse(z.array(EnrichedReplierSchema), "The organization's audience"),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not a member of this organization'),
    },
});

const getOrgNotesRoute = createAppRoute({
    method: 'get',
    path: '/{orgId}/people/{targetUid}/notes',
    tags: ['Organizations'],
    operationId: 'getOrganizationPersonNotes',
    summary: "Get an organization's notes and tags for a person",
    description:
        "Requires membership. Empty defaults (`{ notes: '', tags: [] }`) when no member has written yet.",
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: { params: OrgTargetParams },
    responses: {
        200: jsonResponse(OrgPersonNotesSchema, "The organization's notes"),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not a member of this organization'),
    },
});

const setOrgNotesRoute = createAppRoute({
    method: 'post',
    path: '/{orgId}/people/{targetUid}/notes',
    tags: ['Organizations'],
    operationId: 'updateOrganizationPersonNotes',
    summary: "Update an organization's notes and tags for a person",
    description:
        'Requires membership; any member may write. Merge-write: a field left out keeps its value. Last write wins, ' +
        'and the writer is recorded as `updatedBy`.',
    // `burst`, like the personal notes route: every writer is a debounced autosave.
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.burst)] as const,
    request: {
        params: OrgTargetParams,
        body: { content: { 'application/json': { schema: OrgPersonNotesUpdateSchema } } },
    },
    responses: {
        200: jsonResponse(z.null(), 'Saved'),
        400: errorResponse('Invalid request'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not a member of this organization'),
    },
});

export function registerOrgPeopleRoutes(app: OpenAPIHono): void {
    app.openapi(listOrgPeopleRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { orgId } = c.req.valid('param');
        if (!(await organizationService.getMemberRole(orgId, uid))) {
            return c.json(errorEnvelope(c, 'Not a member of this organization'), 403);
        }

        const rollups = await listOrgPeople(orgId);
        if (rollups.length === 0) {
            return c.json({ success: true as const, data: [] }, 200);
        }

        // One batched profile read and one label read, never per person.
        const [profiles, viewerLabels, orgGroup] = await Promise.all([
            loadUserProfiles(rollups.map((r) => r.personUid)),
            personEnrichmentsService.getDisplayNames(uid),
            getOrgGroup(orgId).catch(() => null),
        ]);

        const actorDid = orgGroup?.groupDid ?? null;
        const targetDids: string[] = [];
        for (const profile of profiles.values()) {
            if (profile.bluesky?.did) targetDids.push(profile.bluesky.did);
        }

        const graphCache = await readAtprotoGraphCache(actorDid, targetDids);
        if (
            graphCache.staleRelationshipDids.length > 0 ||
            graphCache.staleProfileDids.length > 0
        ) {
            runAfterResponse(
                c,
                refreshAtprotoGraph(
                    actorDid,
                    graphCache.staleRelationshipDids,
                    graphCache.staleProfileDids,
                ),
            );
        }

        const people = rollups.flatMap((r) => {
            const profile = profiles.get(r.personUid);
            const counts = {
                totalReplies: r.totalReplies,
                lastReplyDate: r.lastReplyAt,
                firstReplyAt: r.firstReplyAt,
                memberReplies: r.memberCounts,
                viewerDisplayName: viewerLabels[r.personUid],
            };
            if (!profile) {
                // Same rule as the personal list: the withheld-caller-ID sentinel
                // is kept, any other missing profile is a deleted account.
                return r.personUid === ANONYMOUS_REPLIER_UID ? [{ profile: { id: r.personUid }, ...counts }] : [];
            }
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
                    ...counts,
                    ...(atprotoRelationship ? { atprotoRelationship } : {}),
                    ...(atprotoProfile ? { atprotoProfile } : {}),
                },
            ];
        });

        return c.json({ success: true as const, data: people }, 200);
    });

    app.openapi(getOrgNotesRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { orgId, targetUid } = c.req.valid('param');
        if (!(await organizationService.getMemberRole(orgId, uid))) {
            return c.json(errorEnvelope(c, 'Not a member of this organization'), 403);
        }
        const notes = await getOrgPersonNotes(orgId, targetUid);
        return c.json(
            {
                success: true as const,
                data: {
                    notes: notes.notes,
                    tags: notes.tags,
                    updatedBy: notes.updatedBy,
                    lastUpdated: notes.lastUpdated?.toISOString(),
                },
            },
            200,
        );
    });

    app.openapi(setOrgNotesRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { orgId, targetUid } = c.req.valid('param');
        if (!(await organizationService.getMemberRole(orgId, uid))) {
            return c.json(errorEnvelope(c, 'Not a member of this organization'), 403);
        }
        await setOrgPersonNotes(orgId, targetUid, c.req.valid('json'), uid);
        return c.json({ success: true as const, data: null }, 200);
    });
}
