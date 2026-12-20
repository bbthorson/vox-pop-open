import { z } from 'zod';
import { TimestampSchema, OrganizationRecordSchema, OrganizationMemberRecordSchema, OrgInviteRecordSchema, PromptRecordSchema, ReplyRecordSchema, httpsUrl } from './records';
import { TranscriptSegmentSchema } from './audio';

/**
 * Layered Profile Views
 * Each level extends the previous, adding more fields.
 * This ensures sensitive data is only included when appropriate.
 */

/** Public profile — safe to return to any caller. */
export const ProfileViewBasicSchema = z.object({
    id: z.string(),
    handle: z.string().nullable().optional(),
    // `displayName` and `bio` are `.nullable()` — the database stores `null`
    // for empty values on these fields, and Zod's
    // `.optional()` alone rejects `null`. This hit dashboard rendering on the
    // Phase 3.1 HTTP cutover, when transport-layer Zod validation started
    // actually exercising the wire shape. Consumers already use truthy
    // checks / `??` / `||`, so widening the type to include `null` is safe.
    displayName: z.string().nullable().optional(),
    avatarUrl: z.string().nullable().optional(),
    bio: z.string().nullable().optional(),
    /** Personal website link surfaced on the public profile. */
    website: z.string().nullable().optional(),
    /** Public links (label + URL) shown under the bio. */
    links: z.array(z.object({
        label: z.string(),
        url: z.string(),
    })).optional(),
    /**
     * The account's AT Protocol identity, whenever one is linked. Public since
     * 2026-12-20: every creator signs in with atproto, the identity is public
     * on the network already, and a replier who answered with it is someone the
     * creator may know by it (`specs/future/replier-atproto-identity.md`).
     */
    bluesky: z.object({
        handle: z.string(),
        did: z.string(),
    }).optional(),
    stats: z.object({
        followers: z.number().default(0),
        following: z.number().default(0),
        prompts: z.number().default(0),
    }).optional(),
    badges: z.array(z.string()).optional(),
    isVerified: z.boolean().optional(),
    /**
     * `false` only for an unverified inbound-call identity whose caller ID has
     * not passed STIR/SHAKEN A or SMS confirmation
     * (`specs/future/atproto-first-replies.md` § 3.2). Omitted when verified.
     */
    phoneVerified: z.boolean().optional(),
    createdAt: TimestampSchema.optional(),
});
export type ProfileViewBasic = z.infer<typeof ProfileViewBasicSchema>;

/**
 * Project a wider profile (detailed/self/admin) down to the ProfileViewBasic
 * shape. Use this wherever a public-facing response embeds a profile — it
 * keeps PII (phoneNumber, lastSeenAt, unreadReplyCount, settings) and
 * admin fields (blockedUsers, followers, following, reportCount, isBanned)
 * from crossing the public API boundary.
 *
 * Mirrors `toPromptViewPublic` / `toReplyViewPublic`: plain-object projection,
 * no Zod re-validation in the hot path.
 */
export function toProfileViewBasic(profile: {
    id: string;
    handle?: string | null;
    displayName?: string | null;
    avatarUrl?: string | null;
    bio?: string | null;
    website?: string | null;
    links?: Array<{ label: string; url: string }>;
    bluesky?: { handle: string; did: string };
    /** Ignored since 2026-12-20, when the linked identity became public. Accepted so callers needn't change. */
    showBlueskyPublicly?: boolean;
    stats?: { followers: number; following: number; prompts: number };
    badges?: string[];
    isVerified?: boolean;
    createdAt?: unknown;
}): ProfileViewBasic {
    const { id, handle, displayName, avatarUrl, bio, website, links, bluesky, stats, badges, isVerified, createdAt } = profile;
    return {
        id, handle, displayName, avatarUrl, bio, website, links,
        bluesky,
        stats, badges, isVerified, createdAt,
    } as ProfileViewBasic;
}

/**
 * A replier as the prompt owner sees them: exactly the public profile, plus the
 * contact details of a replier who has no public handle (phone-only callers,
 * where calling back is the point of the contact).
 *
 * An allowlist by construction. The owner branch used to start from the full
 * `ProfileView` and strip fields, so every column added to the profile reached
 * the owner by default (the replier's last-seen time, badge counters, onboarding
 * answer, linked Bluesky identity ignoring its opt-in). Extending the *basic*
 * shape inverts that: a new profile field stays private until someone adds it
 * here. Contact details are never present beside a handle
 * (`specs/drafts/relationship-prompt-depth.md` §6); `toReplierForOwner` in the
 * BFF enforces that, this schema only types it.
 */
export const ReplierForOwnerSchema = ProfileViewBasicSchema.extend({
    phoneNumber: z.string().nullable().optional(),
});
export type ReplierForOwner = z.infer<typeof ReplierForOwnerSchema>;

/** Authenticated viewer — includes enrichment data visible to other users. */
export const ProfileViewDetailedSchema = ProfileViewBasicSchema.extend({
    /** AT Protocol Identity link */
    bluesky: z.object({
        handle: z.string(),
        did: z.string(),
    }).optional(),

    usageIntent: z.string().nullable().optional(),
});
export type ProfileViewDetailed = z.infer<typeof ProfileViewDetailedSchema>;

/** Own profile — includes private settings and activity data. */
export const ProfileViewSelfSchema = ProfileViewDetailedSchema.extend({
    phoneNumber: z.string().nullable().optional(),
    lastSeenAt: TimestampSchema.optional(),
    unreadReplyCount: z.number().default(0),
    newReplierCount: z.number().default(0),
    /**
     * Account tier from UserRecord — surfaced on the self profile so clients
     * and downstream services can gate paid features.
     *
     * `.default('free')` rather than `.optional()`: legacy docs predate the
     * field, and the rule for them has always been "treat missing as free" —
     * but as a doc comment that is a default every call site has to remember to
     * apply, and gates are exactly the code where forgetting means granting
     * paid access. Zod applies it once, here, so `tier` is never `undefined`
     * downstream. `apps/telephony`'s `resolveViewer` normalises the same way at
     * its own boundary; this makes the two agree by construction.
     *
     * Note this is Self-only — `ProfileViewBasic`/`Detailed` carry no `tier`,
     * so a viewer never learns another user's plan.
     */
    tier: z.enum(['free', 'creator_pro']).default('free'),
    /**
     * Deprecated 2026-12-20 and ignored: the linked identity is always public
     * (`toProfileViewBasic`). Still read and written so older app builds that
     * send it keep working; nothing decides anything on it.
     */
    showBlueskyPublicly: z.boolean().optional(),
});
export type ProfileViewSelf = z.infer<typeof ProfileViewSelfSchema>;

/**
 * The hydrated profile `loadUserProfile(s)` returns: the self tier. It used to be
 * a wider "admin" tier carrying `blockedUsers`, `followers`/`following` arrays,
 * `reportCount` and `isBanned`; none was ever stored or read (migration 0004
 * surveyed them; so did the 2026-10 schema review), so the tier is gone and this
 * is an alias. Prefer the scoped view for your access level:
 * - ProfileViewBasicSchema (public)
 * - ProfileViewSelfSchema (own profile / GET /users/me)
 * - ReplierForOwnerSchema (a replier, as the prompt owner sees them)
 */
export const ProfileViewSchema = ProfileViewSelfSchema;
export type ProfileView = z.infer<typeof ProfileViewSchema>;

/**
 * A hydrated view of a prompt, including the author's profile.
 */
export const PromptViewSchema = z.object({
    /** AT Protocol URI (e.g. at://did:plc.../app.../123) */
    uri: z.string().optional(),
    /** IPFS Content ID */
    cid: z.string().optional(),
    /** The raw prompt data */
    record: PromptRecordSchema,
    /**
     * The hydrated author: the public, PII-free projection. A prompt is a
     * public artifact, and the BFF only ever composes this shape onto it
     * (`apps/vox-pop-api/src/lib/prompt-author.ts`).
     */
    author: ProfileViewBasicSchema,
    /** Total number of replies */
    replyCount: z.number().default(0),
    likeCount: z.number().default(0),
    updatedAt: TimestampSchema.optional(),
    lastReplyAt: TimestampSchema.optional(),
    tags: z.array(z.string()).optional(),
    visibility: z.enum(["public", "private", "unlisted", "archived"]).default("public"),
    /**
     * The organization an org prompt belongs to (`specs/organizations.md` § 3).
     * Every member of it hears the prompt's replies, so the reply page says
     * whose team the reply goes to.
     */
    organization: z.object({ id: z.string(), name: z.string(), slug: z.string() }).optional(),
    /**
     * The viewer follows this org prompt: it shows under their "Mine and
     * followed" and its new replies notify them. Only the org's prompt list
     * carries it.
     */
    following: z.boolean().optional(),
    analytics: z.object({
        /**
         * Audience reach — `specs/prompt-reach-analytics.md`. Composed by the
         * BFF from `prompt_app_state`, NOT by Antiphony: per CLAUDE.md's
         * boundary test the platform holds facts about the audio bytes and the
         * app holds facts about how an audience behaved toward them.
         *
         * These read `.optional()` and NOT `.default(0)`, which they were until
         * phase 1 wrote them for the first time. Absent means "never observed",
         * which every prompt published before the counters existed genuinely
         * is — there is no backfill and no historical source. Defaulting to 0
         * would tell a creator their year-old prompt was seen zero times, next
         * to the replies proving otherwise.
         *
         * Advisory only. The beacon that feeds them is public and inflatable, so
         * nothing that spends, gates, bills or ranks may read them.
         */
        views: z.number().optional(),
        listens: z.number().optional(),
        /**
         * Mean engagementScore (1–10) across this prompt's replies that
         * completed AI enrichment, including ones the owner archived in the
         * inbox (archiving is triage, not deletion). `null` when none are
         * scored — 0 would alias a valid bottom-of-range score. Aggregated by
         * the BFF on read from `reply_enrichments` (migration 0011), and only
         * for the prompt's author; absent on every other read.
         */
        avgEngagementScore: z.number().nullable().optional(),
        /**
         * Counts of the same scored replies grouped by sentiment. Keys
         * lowercase by convention; the stored enum
         * (`Positive | Neutral | Negative`) is mapped by the BFF's query.
         */
        sentimentBreakdown: z.object({
            positive: z.number(),
            neutral: z.number(),
            negative: z.number(),
        }).optional(),
        /**
         * Where this prompt's replies are in AI enrichment, so the dashboard
         * can tell "still scoring" (`pending`) from "your plan does not score
         * replies" (`gated`) — two states that otherwise both look like an
         * absent average. Present exactly when the two fields above are.
         */
        enrichment: z.object({
            scored: z.number(),
            pending: z.number(),
            gated: z.number(),
        }).optional(),
    }).optional(),
    moderation: z.object({
        flagged: z.boolean().default(false),
        reason: z.string().optional(),
    }).optional(),
    // AI Enrichment Fields (Hydrated from Record but hidden from Record Schema)
    aiLabels: z.array(z.string()).optional(),
    aiSummary: z.string().optional(),
    aiStatus: z.enum(['pending', 'complete', 'error']).optional(),
    aiError: z.string().optional(),
    transcription: z.string().optional(),
    /**
     * Length of the prompt's audio, from Antiphony's `embed.durationMs` — a
     * fact about the bytes, resolved upstream against the processed variant.
     * Optional: a prompt whose processing hasn't reported a duration yet has
     * none, and a guess would be worse than nothing (the OG card prints it).
     */
    durationMs: z.number().min(0).optional(),
    /**
     * Antiphony's time-coded transcript (`embed.transcript.segments`), carried
     * through unchanged — upstream's own `TranscriptSegmentSchema`, not a local
     * copy. `transcription` above is the flat rollup of the same transcript;
     * the segments are what the share video burns in as captions
     * (`specs/future/social-video-revival.md` § 6.2) and what the public prompt
     * page captions playback from (`apps/public/src/components/public/PromptCaption.tsx`).
     * Absent until Antiphony's transcribe stage has produced one.
     *
     * Not secret: it is the words of audio anyone can already play, and
     * Antiphony lifts it into every read of the embed. It is left out of
     * `PromptViewPublicSchema` only because the profile cards that use that
     * shape have no player to caption, not to hide it.
     */
    transcriptSegments: z.array(TranscriptSegmentSchema).optional(),
    /**
     * Where Antiphony's transcribe stage stands (`embed.processing.transcribe`):
     * `pending` while it runs, then `ready`, `failed` or `skipped`. Absent when
     * transcription was never requested, or for a post written before
     * processing state existed. The share video waits on `pending` rather than
     * rendering without captions. Owner-tier, like `transcriptSegments`.
     */
    transcriptStatus: z.enum(['pending', 'ready', 'failed', 'skipped']).optional(),
    /**
     * Antiphony's `viewer.isAuthor` for the actor the BFF read this prompt as.
     * Undefined when the read carried no viewer state; callers that gate on
     * authorship fall back to comparing `record.authorId` with the session uid.
     */
    viewerIsAuthor: z.boolean().optional(),
    /**
     * The creator's Bluesky two-post thread for this prompt
     * (`specs/future/bluesky-posting.md` § 2.4). Public so the prompt page can
     * fetch and display the thread's replies when `showReplies` is true.
     */
    blueskyPost: z.object({
        postUri: z.string(),
        postCid: z.string(),
        replyUri: z.string(),
        replyCid: z.string(),
        did: z.string(),
        postedAt: z.string(),
        showReplies: z.boolean(),
    }).optional(),
});
export type PromptBlueskyPost = NonNullable<z.infer<typeof PromptViewSchema>['blueskyPost']>;
export type PromptView = z.infer<typeof PromptViewSchema>;

/**
 * Public-safe PromptView schema — strips owner-only enrichment fields AND
 * narrows the nested `author` to `ProfileViewBasicSchema` so PII (phone,
 * lastSeen, reply counts) and admin fields (blockedUsers, moderation
 * counters, ban state) never cross the public API boundary.
 *
 * Mirrors `ReplyViewPublicSchema`'s omit pattern, plus a deliberate
 * `.extend({ author })` to enforce the narrower profile shape. The API
 * contract itself now reflects the intended public surface — future
 * callers can't accidentally leak admin fields through the author slot.
 */
export const PromptViewPublicSchema = PromptViewSchema.omit({
    analytics: true,
    moderation: true,
    aiLabels: true,
    aiSummary: true,
    aiStatus: true,
    aiError: true,
    transcription: true,
    transcriptSegments: true,
    transcriptStatus: true,
    viewerIsAuthor: true,
}).extend({
    author: ProfileViewBasicSchema,
});
export type PromptViewPublic = z.infer<typeof PromptViewPublicSchema>;

/**
 * Strips owner-only enrichment fields from a PromptView AND narrows the
 * nested author to `ProfileViewBasic` shape. Defense-in-depth against PII
 * leakage: even if a caller forgets to validate against
 * `PromptViewPublicSchema`, the returned object only carries the basic
 * author fields.
 *
 * Does not re-validate with Zod (matches the `toReplyViewPublic` pattern
 * — re-validation in the hot path of every public response is
 * prohibitively expensive for a defensive copy).
 */
export function toPromptViewPublic(prompt: PromptView): PromptViewPublic {
    /* eslint-disable @typescript-eslint/no-unused-vars */
    const { analytics, moderation, aiLabels, aiSummary, aiStatus, aiError, transcription, transcriptSegments, transcriptStatus, viewerIsAuthor, ...rest } = prompt;
    /* eslint-enable @typescript-eslint/no-unused-vars */
    // Delegate author projection to `toProfileViewBasic` — it owns the
    // public-vs-private allowlist. Manual
    // destructuring drifts out of sync and leaks fields the helper would have
    // stripped.
    return {
        ...rest,
        author: toProfileViewBasic(rest.author),
    };
}


/**
 * A hydrated view of a reply, including author and recipient profiles.
 */
export const ReplyViewSchema = z.object({
    record: ReplyRecordSchema,
    /** The replier as the prompt owner sees them (public profile + handle-less contact details). */
    author: ReplierForOwnerSchema,
    /** Private display name the viewing user saved for this replier on the People screen. */
    viewerDisplayName: z.string().optional(),
    recipient: ProfileViewBasicSchema,
    /** GCS Storage Path for audio file */
    storagePath: z.string().optional(),
    duration: z.number().optional(),
    updatedAt: TimestampSchema.optional(),
    isRead: z.boolean(),
    readBy: z.array(z.string()).default([]),
    isDeleted: z.boolean().default(false),
    reactions: z.record(z.string(), z.number()).optional(),
    moderation: z.object({
        flagged: z.boolean().default(false),
        reason: z.string().optional(),
    }).optional(),
    // AI Enrichment Fields (Hydrated from Record but hidden from Record Schema)
    aiLabels: z.array(z.string()).optional(),
    aiSummary: z.string().optional(),
    aiStatus: z.enum(['pending', 'complete', 'error', 'skipped_too_short', 'gated']).optional(),
    aiError: z.string().optional(),
    transcription: z.string().optional(),
    sentiment: z.enum(['Positive', 'Negative', 'Neutral']).optional(),
    /** Must match the widened enum in `ReplyRecordSchema.energyLevel`. */
    energyLevel: z.enum(['High', 'Low', 'Neutral']).optional(),
    engagementScore: z.number().min(1).max(10).optional(),
    // === Voice-isolation enrichment (lifted; see specs/ai-enrichment-split.md) ===
    //
    // `enhancedAudioUrl` is the only one of these the public view keeps —
    // it replaces `audioUrl` for downstream players when present.
    // `enhancedStoragePath` is private (storage paths are server-side
    // bookkeeping).
    enhancedAudioUrl: httpsUrl().optional(),
    enhancedStoragePath: z.string().optional(),
    /** @private Confirmed listener phone number (never exposed publicly) */
    listenerPhoneNumber: z.string().regex(/^\+[1-9]\d{1,14}$/).optional(),
    /**
     * @private Per-viewer private notes about this reply (CRM enrichment).
     * Lifted into the view from `enrichments/replies/{id}.notes` by the
     * hydrator when the viewer is the prompt author. Never populated for
     * non-author viewers; defensively stripped by `toReplyViewPublic`.
     */
    notes: z.string().optional(),
});
export type ReplyView = z.infer<typeof ReplyViewSchema>;

/**
 * Public-safe ReplyView schema — strips PII, author-private CRM, and
 * paid-tier AI fields. Use this for ALL client-facing API responses
 * served to non-author viewers. Keep ReplyView for internal/service use
 * and for the prompt author's own dashboard.
 *
 * Strip groups (see `specs/ai-enrichment-split.md` § 2):
 * - PII: `listenerPhoneNumber`
 * - Author-private CRM: `notes`, `viewerDisplayName`
 * - AI enrichment (private cluster): everything except `transcription`.
 *   Transcription IS public — it's shown on the public reply detail page,
 *   in RSS item descriptions, and as video subtitles.
 * - Voice isolation: keep `enhancedAudioUrl` (used as primary audio for
 *   downstream players when present), strip `enhancedStoragePath` (server-
 *   side bookkeeping).
 * - Social-video: strip the entire cluster. The URL points at a creator-
 *   only generated artifact; the reply page does NOT render it.
 *
 * Note: `listenerPhoneNumber` is not currently populated during hydration,
 * but the omit provides defense-in-depth in case stored rows carry the field
 * from SIP/phone flows.
 */
export const ReplyViewPublicSchema = ReplyViewSchema.omit({
    listenerPhoneNumber: true,
    notes: true,
    viewerDisplayName: true,
    // AI cluster — only `transcription` survives.
    aiStatus: true,
    aiError: true,
    aiSummary: true,
    aiLabels: true,
    sentiment: true,
    energyLevel: true,
    engagementScore: true,
    // Voice isolation — keep enhancedAudioUrl, strip the path.
    enhancedStoragePath: true,
}).extend({
    // Narrow `ReplierForOwnerSchema` (which carries `phoneNumber`) to the
    // public basic profile so phone-only repliers' numbers never leak.
    author: ProfileViewBasicSchema,
});
export type ReplyViewPublic = z.infer<typeof ReplyViewPublicSchema>;

/**
 * Strips private fields from a ReplyView, returning a client-safe object.
 * Works on plain objects (does not re-validate with Zod for performance).
 *
 * See `ReplyViewPublicSchema` above for the field-by-field rationale.
 * The destructure list MUST stay in lockstep with the schema's `omit`
 * list — drift means a field gets typed as stripped but isn't.
 */
export function toReplyViewPublic(reply: ReplyView): ReplyViewPublic {
    /* eslint-disable @typescript-eslint/no-unused-vars */
    const {
        listenerPhoneNumber,
        notes,
        viewerDisplayName,
        // AI cluster (only transcription stays public)
        aiStatus,
        aiError,
        aiSummary,
        aiLabels,
        sentiment,
        energyLevel,
        engagementScore,
        // Voice isolation (only enhancedAudioUrl stays public)
        enhancedStoragePath,
        author,
        ...publicReply
    } = reply;
    /* eslint-enable @typescript-eslint/no-unused-vars */
    return {
        ...publicReply,
        author: toProfileViewBasic(author),
    } as ReplyViewPublic;
}



// #endregion

// #region Organization Views
// =================================================================================================

export const OrganizationViewSchema = z.object({
    record: OrganizationRecordSchema,
    memberCount: z.number().default(1),
    currentUserRole: z.enum(['owner', 'admin', 'member']).optional(),
});
export type OrganizationView = z.infer<typeof OrganizationViewSchema>;

/**
 * Public-safe OrganizationView — what an anonymous caller may see.
 *
 * ## Why this exists
 *
 * `OrganizationViewSchema.record` is the whole `OrganizationRecord`, and two
 * routes returning it are unauthenticated: `GET /organizations/slug/{slug}` and
 * `GET /organizations/slug/{slug}/profile`. So `domainVerificationToken`,
 * `billingEmail`, `stripeCustomerId`, `subscriptionStatus` and `ownerId` were
 * all readable by anyone who could guess a slug. Migration 0004 states that the
 * verification token is "never projected into a view" — but the view *was* the
 * record, so the guarantee was written down and nowhere enforced.
 *
 * The token is the sharp one: it is the secret proving control of a DNS zone,
 * and domain verification is what enables auto-join. Handing it to an anonymous
 * reader lets them publish it themselves.
 *
 * Same `omit` idiom as {@link PromptViewPublicSchema} — an explicit deny list on
 * the schema, mirrored by a projection function, so the two cannot drift.
 * `domain` goes too: an unverified `domain` is an unproven claim about someone
 * else's zone, and `domainVerified` alone answers everything a public page asks.
 */
export const OrganizationRecordPublicSchema = OrganizationRecordSchema.omit({
    ownerId: true,
    domain: true,
    domainVerificationToken: true,
    billingEmail: true,
    stripeCustomerId: true,
    subscriptionStatus: true,
    tier: true,
});
export type OrganizationRecordPublic = z.infer<typeof OrganizationRecordPublicSchema>;

export const OrganizationViewPublicSchema = z.object({
    record: OrganizationRecordPublicSchema,
    memberCount: z.number().default(1),
});
export type OrganizationViewPublic = z.infer<typeof OrganizationViewPublicSchema>;

/**
 * Projects an `OrganizationView` down to what a public page needs.
 *
 * Defense in depth, exactly as `toPromptViewPublic` is: a caller that forgets
 * to validate against {@link OrganizationViewPublicSchema} still hands back an
 * object with no billing or verification fields on it. `currentUserRole` is
 * dropped with them — an anonymous caller has no role, and the routes that do
 * report one are member-gated.
 *
 * Does not re-validate with Zod, matching the sibling projections.
 */
export function toOrganizationViewPublic(org: OrganizationView): OrganizationViewPublic {
    /* eslint-disable @typescript-eslint/no-unused-vars */
    const {
        ownerId,
        domain,
        domainVerificationToken,
        billingEmail,
        stripeCustomerId,
        subscriptionStatus,
        tier,
        ...publicRecord
    } = org.record;
    /* eslint-enable @typescript-eslint/no-unused-vars */
    return { record: publicRecord, memberCount: org.memberCount };
}

export const OrganizationMemberViewSchema = z.object({
    record: OrganizationMemberRecordSchema,
    profile: ProfileViewBasicSchema,
});
export type OrganizationMemberView = z.infer<typeof OrganizationMemberViewSchema>;

export const OrgInviteViewSchema = z.object({
    record: OrgInviteRecordSchema,
    /** Display name of the user who sent the invite */
    inviterName: z.string().optional(),
    /** Name of the organization */
    orgName: z.string(),
});
export type OrgInviteView = z.infer<typeof OrgInviteViewSchema>;

// #endregion

// #region DEPRECATED Schemas
// =================================================================================================
// These schemas are being replaced by the Record/View pattern.
// They are kept for backward compatibility during the migration.
// =================================================================================================






// #endregion

// #region Other Types
// =================================================================================================

export interface VoxPopEmbedWidgetProps {
    promptId?: string;
    targetUserId?: string;
    onRecordingStateChange?: (isRecording: boolean) => void;
    className?: string;
}

export const PromptRepliersSchema = z.object({
    promptId: z.string(),
    repliers: z.record(z.string(), z.object({
        firstReplyAt: TimestampSchema,
        lastReplyAt: TimestampSchema,
        replyCount: z.number(),
    })),
});
export type PromptRepliers = z.infer<typeof PromptRepliersSchema>;

/**
 * Prompt joined with its hydrated replies. The serverProxy HTTP transport
 * sends `replies: []` today (replies are fetched client-side on demand), but
 * the shape is kept for parity with the in-process service.
 */
export const PromptWithRepliesSchema = PromptViewSchema.extend({
    replies: z.array(ReplyViewSchema),
});
export type PromptWithReplies = z.infer<typeof PromptWithRepliesSchema>;

/**
 * Per-replier summary (handle + counts + first/last reply timestamps).
 * Timestamps are ISO strings on the wire; the service serializes them before
 * returning.
 */
export const ReplierSchema = z.object({
    handle: z.string(),
    /** ISO date string */
    lastReplyDate: z.string(),
    /** ISO date string */
    firstReplyAt: z.string(),
    totalReplies: z.number(),
});
export type Replier = z.infer<typeof ReplierSchema>;

/**
 * Discriminated union returned by `feedService.resolveHandle`. Either a user
 * (when the handle resolves to a user profile) or an organization (when it
 * resolves to an org slug). The service returns `null` when neither matches —
 * callers that need the null case should wrap this in `.nullable()`.
 */
export const HandleResolutionSchema = z.discriminatedUnion('type', [
    // Public endpoint (`GET /resolve/:handle`) — project to the basic shape so
    // PII/admin fields (phoneNumber, settings, blockedUsers, …) never
    // cross the public API boundary. See `toProfileViewBasic`.
    z.object({ type: z.literal('user'), profile: ProfileViewBasicSchema }),
    // Same reasoning, same boundary — projected for the same reason the user
    // branch above is. This line said `OrganizationViewSchema` (the whole
    // record: billing email, Stripe id, the DNS verification token) directly
    // beneath a comment promising the public endpoint leaks nothing, which is
    // how it survived: the guarantee and the violation were one line apart.
    z.object({ type: z.literal('org'), org: OrganizationViewPublicSchema }),
]);
export type HandleResolution = z.infer<typeof HandleResolutionSchema>;

/**
 * Aggregated payload returned by `feedService.getUserProfileData` —
 * profile + their prompts (with empty replies arrays) + repliers summary.
 */
export const UserProfileDataSchema = z.object({
    // Public endpoint (`GET /users/:handle/profile`) — basic shape only, so the
    // owner's PII/admin fields never serialize to anonymous callers.
    profileUser: ProfileViewBasicSchema,
    // Each prompt's nested `author` is the profile owner, hydrated from the
    // wide admin profile (`getPromptsForUser` prefetches via getUserDataByUid).
    // Use the PUBLIC prompt/reply shapes so that nested author PII
    // (phoneNumber, settings, …) and owner-only prompt enrichment never leak.
    allPromptsWithReplies: z.array(PromptViewPublicSchema.extend({
        replies: z.array(ReplyViewPublicSchema),
    })),
    repliers: z.array(ReplierSchema),
});
export type UserProfileData = z.infer<typeof UserProfileDataSchema>;

/**
 * Aggregated payload returned by `feedService.getOrgProfileData` — org
 * details and org-context prompts (live only).
 */
export const OrgProfileDataSchema = z.object({
    // The PUBLIC projection: this payload backs the anonymous `/@slug` page.
    // See `OrganizationViewPublicSchema` and `PromptViewPublicSchema` for what
    // they drop and why.
    org: OrganizationViewPublicSchema,
    prompts: z.array(PromptViewPublicSchema),
});
export type OrgProfileData = z.infer<typeof OrgProfileDataSchema>;

/** Follow relationship between the viewer (or org) and a replier on AT Protocol. */
export const AtprotoRelationshipSchema = z.object({
    followsYou: z.boolean(),
    youFollow: z.boolean(),
});
export type AtprotoRelationship = z.infer<typeof AtprotoRelationshipSchema>;

/** Cached public AT Protocol profile fields (deliberately omits follower counts). */
export const AtprotoCachedProfileSchema = z.object({
    displayName: z.string().optional(),
    avatarUrl: z.string().optional(),
    bio: z.string().optional(),
});
export type AtprotoCachedProfile = z.infer<typeof AtprotoCachedProfileSchema>;

/** Enriched replier with full profile data for CRM views */
export const EnrichedReplierSchema = z.object({
    profile: ProfileViewBasicSchema,
    totalReplies: z.number(),
    /** ISO date string */
    lastReplyDate: z.string(),
    /** ISO date string */
    firstReplyAt: z.string(),
    /** Phone number for anonymous repliers (from their verified phone sign-in, only visible to prompt author) */
    phoneNumber: z.string().optional(),
    /**
     * The viewing creator's own label for this person, lifted from their
     * tier-2 `PersonEnrichmentRecord.displayName`. Deliberately NOT folded
     * into `profile.displayName`: that field is the target's own canonical
     * profile, and overwriting it would make one creator's private label look
     * like a fact about the account. Clients resolve the label with
     * `personLabel()` — viewer label first, then the canonical profile.
     */
    viewerDisplayName: z.string().optional(),
    /**
     * Org audience only (`GET /organizations/{orgId}/people`): how many of this
     * person's replies went to each member's prompts, keyed by member uid.
     * Absent on the personal list.
     */
    memberReplies: z.record(z.string(), z.number()).optional(),
    /** Cached follow relationship to the creator (or org) DID, when available. */
    atprotoRelationship: AtprotoRelationshipSchema.optional(),
    /** Cached public AT Protocol profile fields (display name, avatar, bio). */
    atprotoProfile: AtprotoCachedProfileSchema.optional(),
});
export type EnrichedReplier = z.infer<typeof EnrichedReplierSchema>;

/** Person-level CRM data (private to prompt author) */
export interface ContactCrmData {
    notes: string;
    tags: string[];
    lastUpdated: string; // ISO date string
}


// #endregion

/**
 * The atproto name a profile goes by, when it has one: the handle, or the DID
 * when the handle never verified. Such an account has no Vox Pop handle to
 * edit (specs/future/replier-atproto-identity.md § 7), so settings show this
 * read-only instead.
 */
export function atprotoName(profile: { handle?: string | null; bluesky?: { handle: string } | null }): string | undefined {
    if (profile.bluesky?.handle) return profile.bluesky.handle;
    if (profile.handle?.startsWith('did:')) return profile.handle;
    return undefined;
}
