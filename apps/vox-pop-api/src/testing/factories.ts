import type { z } from 'zod';
import {
    ConnectorConfigRecordSchema,
    ScreeningRuleRecordSchema,
    OrganizationRecordSchema,
    OrganizationMemberRecordSchema,
    OrgInviteRecordSchema,
} from 'shared/types/records';
import {
    ProfileViewSchema,
    OrganizationViewSchema,
    OrganizationMemberViewSchema,
    OrgInviteViewSchema,
} from 'shared/types/views';
import { AntiphonyPostViewSchema, type AntiphonyPostView } from '../lib/antiphony-post-view.js';
import type { AntiphonyResult } from '../lib/antiphony-client.js';
import type { ComposedReplyView } from '../lib/composed-reply-view.js';

/**
 * Typed fixtures for the BFF tests.
 *
 * ## Why they parse
 *
 * Each factory merges its overrides onto a minimal valid value and runs the
 * result through the shared Zod schema the production code reads it with. Two
 * things follow:
 *
 * - **The fixture is a value the schema can produce.** Defaults are filled
 *   (`ProfileView.tier`, `ConnectorConfigRecord.status`), timestamps become
 *   `Date`s, and an invalid override throws at the line that built it, not
 *   three calls later inside the route.
 * - **It type-checks where the real value goes,** so
 *   `vi.mocked(loadUserProfile).mockResolvedValue(makeProfile({ id: 'u-1' }))`
 *   needs no cast. These replaced 50-odd `as never` casts, each a place a
 *   fixture could drift from the shape it stood in for and nothing would say so.
 *
 * Overrides are shallow: a nested override (`record`, `viewer`, `settings`)
 * replaces the default's object rather than merging into it.
 *
 * ## What does not belong here
 *
 * A fixture one file uses. Keep it in that file, built on these if it can.
 * Add a factory here when a second file needs the same shape.
 *
 * This module imports no route, binding or client module at runtime, so a test
 * may mock any of them and still import these.
 */

const T0 = '2026-06-01T00:00:00.000Z';

/**
 * `value` as a client reads it back from a JSON response: `Date`s become ISO
 * strings and `undefined` fields drop out. For asserting a response body
 * against a fixture, since the factories hand back parsed values:
 *
 * ```typescript
 * expect(body.data).toEqual(wire({ ...post, replyCount: 0 }));
 * ```
 */
export function wire(value: unknown): unknown {
    return JSON.parse(JSON.stringify(value));
}

/** A user profile, as `loadUserProfile` / `loadUserProfiles` return it. */
export function makeProfile(overrides: z.input<typeof ProfileViewSchema>) {
    return ProfileViewSchema.parse(overrides);
}

/** `loadUserProfiles`' result: a map keyed by uid. */
export function profileMap(...profiles: z.input<typeof ProfileViewSchema>[]) {
    return new Map(profiles.map((p) => [p.id, makeProfile(p)]));
}

type PostInput = z.input<typeof AntiphonyPostViewSchema>;

/**
 * A post as Antiphony returns it (`GET /api/v1/posts/:id`). `id` sets the
 * rkey of `uri`, which is what the BFF reads back as the post id.
 *
 * ## The one fixture that is not the parsed value
 *
 * The Antiphony read helpers JSON-parse the upstream body without running a Zod
 * transform over it, so what a route receives has **string** timestamps, whatever `T`
 * says. A `Date` here would hide exactly the bug that split once broke: a
 * predicate calling `.getTime()` on `record.createdAt` passes against a `Date`
 * fixture and throws on the real wire value. So this parses (to validate and
 * strip), then round-trips through JSON, and returns the wire shape under the
 * declared type. The cast is that gap, stated once.
 */
export function makeAntiphonyPost(overrides: Partial<PostInput> & { id?: string } = {}): AntiphonyPostView {
    const { id = 'p1', ...rest } = overrides;
    const parsed = AntiphonyPostViewSchema.parse({
        uri: `at://did:plc:author/dev.antiphony.audio.post/${id}`,
        cid: `cid-${id}`,
        kind: 'prompt',
        authorId: 'author-1',
        record: { text: 'What should we build next?', createdAt: T0 },
        viewer: { isAuthor: true, canReply: true },
        ...rest,
    });
    // The wire shape: string timestamps under a type that says `Date` (above).
    return wire(parsed) as AntiphonyPostView;
}

/** A reply post: `kind: 'reply'` plus the `reply` refs pointing at `parentId`. */
export function makeAntiphonyReply(
    overrides: Partial<PostInput> & { id?: string; parentId?: string } = {},
): AntiphonyPostView {
    const { id = 'r1', parentId = 'p1', ...rest } = overrides;
    const parent = { uri: `at://did:plc:author/dev.antiphony.audio.post/${parentId}`, cid: `cid-${parentId}` };
    return makeAntiphonyPost({
        id,
        kind: 'reply',
        authorId: 'replier-1',
        record: { text: 'A reply', createdAt: T0, reply: { root: parent, parent } },
        viewer: { isAuthor: false, canReply: true },
        ...rest,
    });
}

/** A successful `AntiphonyResult`. */
export function antiphonyOk<T>(data: T, status = 200): AntiphonyResult<T> {
    return { ok: true, status, data };
}

/** A failed `AntiphonyResult`, with the error envelope Antiphony relays. */
export function antiphonyError(status: number, message = 'upstream error'): AntiphonyResult<never> {
    return { ok: false, status, errorBody: { success: false, error: { message }, requestId: 'req-upstream' } };
}

/** A successful paginated `AntiphonyResult`. */
export function antiphonyPage<T>(items: T[], nextCursor: string | null = null): AntiphonyResult<{ items: T[]; nextCursor: string | null }> {
    return antiphonyOk({ items, nextCursor });
}

/**
 * `composeRepliesForView` with no app state: each post gains the bare author
 * and default app fields the real composer adds when it has nothing to merge.
 * For tests that stub the composer to isolate a route from its database reads.
 */
export async function composeWithoutAppState(posts: AntiphonyPostView[]): Promise<ComposedReplyView[]> {
    return posts.map((post) => ({
        ...post,
        author: makeProfile({ id: post.authorId }),
        isRead: false,
        status: 'live',
    }));
}

/** A connector config, as `connectorConfigService.getConfig` returns it. */
export function makeConnectorConfig(overrides: Partial<z.input<typeof ConnectorConfigRecordSchema>> = {}) {
    return ConnectorConfigRecordSchema.parse({
        connectorType: 'telephony',
        ownerId: 'u-1',
        createdAt: T0,
        updatedAt: T0,
        ...overrides,
    });
}

/** A screening rule, as `screeningService` returns it. */
export function makeScreeningRule(overrides: Partial<z.input<typeof ScreeningRuleRecordSchema>> = {}) {
    return ScreeningRuleRecordSchema.parse({
        id: 'rule-1',
        ownerId: 'u-1',
        e164: '+15551234567',
        label: null,
        action: 'allow',
        source: 'manual',
        expiresAt: null,
        createdAt: T0,
        ...overrides,
    });
}

/** An organization record. */
export function makeOrganizationRecord(overrides: Partial<z.input<typeof OrganizationRecordSchema>> = {}) {
    return OrganizationRecordSchema.parse({
        id: 'org-1',
        name: 'Acme Audio',
        slug: 'acme',
        ownerId: 'u-owner',
        createdAt: T0,
        ...overrides,
    });
}

/** An organization view, as `organizationService.getOrganization` returns it. */
export function makeOrganizationView(
    overrides: Partial<Omit<z.input<typeof OrganizationViewSchema>, 'record'>> & {
        record?: Partial<z.input<typeof OrganizationRecordSchema>>;
    } = {},
) {
    const { record, ...rest } = overrides;
    return OrganizationViewSchema.parse({ record: makeOrganizationRecord(record), ...rest });
}

/** A membership record, as `addMember` / `acceptInvite` return it. */
export function makeOrganizationMemberRecord(overrides: Partial<z.input<typeof OrganizationMemberRecordSchema>> = {}) {
    return OrganizationMemberRecordSchema.parse({ orgId: 'org-1', userId: 'u-member', role: 'member', joinedAt: T0, ...overrides });
}

/** A member row, as `organizationService.getMembers` returns it. */
export function makeOrganizationMemberView(
    overrides: { userId?: string; role?: 'owner' | 'admin' | 'member'; orgId?: string } = {},
) {
    const { userId = 'u-member', role = 'member', orgId = 'org-1' } = overrides;
    return OrganizationMemberViewSchema.parse({
        record: makeOrganizationMemberRecord({ orgId, userId, role }),
        profile: { id: userId, handle: `${userId}-handle` },
    });
}

/** An invite record. */
export function makeOrgInviteRecord(overrides: Partial<z.input<typeof OrgInviteRecordSchema>> = {}) {
    return OrgInviteRecordSchema.parse({
        id: 'inv-1',
        orgId: 'org-1',
        targetDid: 'did:plc:invitee1',
        targetHandle: 'invitee.bsky.social',
        role: 'member',
        invitedBy: 'u-owner',
        createdAt: T0,
        expiresAt: '2026-06-08T00:00:00.000Z',
        ...overrides,
    });
}

/** An invite view, as `organizationService.hydrateInvite` returns it. */
export function makeOrgInviteView(
    overrides: { record?: Partial<z.input<typeof OrgInviteRecordSchema>>; orgName?: string; inviterName?: string } = {},
) {
    const { record, orgName = 'Acme Audio', ...rest } = overrides;
    return OrgInviteViewSchema.parse({ record: makeOrgInviteRecord(record), orgName, ...rest });
}
