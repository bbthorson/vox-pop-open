import { z } from 'zod';
import { ConnectorConfigRecordSchema, TimestampSchema, httpsUrl } from './types/records';
import { AudioEmbedSchema, ReplyRefSchema, AudioPostViewSchema } from './types/audio';
import { ProfileViewSelfSchema } from './types/views';
import { TenantStatsSchema } from './types/stats';

/**
 * Create-request codec for the new Antiphony `dev.antiphony.audio.post` model
 * (Stream 1, additive — does not replace `CreatePromptRequestSchema`). The
 * audio is uploaded first (signed-URL flow); the request references it as the
 * embed. `reply` presence makes the new post a reply; absence makes it a
 * prompt. `originAppId`/`authorId`/`kind` are stamped server-side, not sent.
 */
export const CreateAudioPostRequestSchema = z.object({
  /** User-authored text; may be empty for pure-audio posts. */
  text: z.string().max(3000).default(''),
  /** Optional headline (prompt feature). */
  title: z.string().max(3000).optional(),
  /** The uploaded audio attachment. */
  embed: AudioEmbedSchema.optional(),
  /** Present ⇒ this is a reply (StrongRef root + parent). */
  reply: ReplyRefSchema.optional(),
  /** BCP-47 language tags. */
  langs: z.array(z.string()).max(3).optional(),
  /** Author self-label values (content warnings). */
  selfLabels: z.array(z.string()).optional(),
  /**
   * Opt-in audio processing, forwarded to Antiphony's create as-is.
   *
   * Deliberately narrower than Antiphony's own processing request: only
   * `denoise` is accepted, because it is the one stage this app exposes and
   * the one it gates (`audio.voice-isolation`, Creator Pro — the BFF refuses a
   * free account with `TierRequiredError`). `.strict()` so an unexposed stage
   * (`waveform`) is a 400 rather than a silently-forwarded spend.
   *
   * `transcribe` and `trim` are not here because they are not choices: the
   * BFF's `POST /prompts` sets both on every prompt, and `reply-creation.ts`
   * sets `transcribe` on every reply. A client naming them is a 400 too.
   */
  processing: z.object({ denoise: z.boolean().optional() }).strict().optional(),
})
  // A reply is a caption on someone else's prompt — it carries no title.
  .refine((d) => !(d.reply && d.title), {
    message: 'Replies cannot have a title',
    path: ['title'],
  })
  // Reject completely empty posts: require text or an audio embed.
  .refine((d) => d.text.trim().length > 0 || !!d.embed, {
    message: 'Post must have text or an audio embed',
    path: ['text'],
  });
export type CreateAudioPostRequest = z.infer<typeof CreateAudioPostRequestSchema>;

/**
 * Create-request codec for `POST /api/v1/replies` on the Vox Pop BFF (Stream
 * 4 F3, "write ops"). Simpler than `CreateAudioPostRequestSchema`: callers
 * (apps/web, apps/telephony) know "the id of the thing I'm answering," not a
 * StrongRef pair — the BFF resolves `parentPostId` to `reply: {root, parent}`
 * server-side (`resolveReplyRefs` in `apps/vox-pop-api/src/lib/reply-creation.ts`)
 * before calling Antiphony's `POST /api/v1/posts`. No `title` — a reply is a
 * caption on someone else's prompt, and the record invariant forbids one.
 */
export const CreateReplyRequestSchema = z
  .object({
    /** The post id being replied to — a prompt OR another reply. */
    parentPostId: z.string().min(1),
    text: z.string().max(3000).default(''),
    embed: AudioEmbedSchema.optional(),
    /**
     * Embed-redirect flow: audio staged anonymously via
     * `POST /audio/upload-pending` before anyone had authenticated. The BFF
     * resolves it, uploads the bytes to Antiphony as the now-known actor, and
     * builds the `embed` itself — so this is an ALTERNATIVE audio source to
     * `embed`, never a companion to it.
     */
    pendingUploadId: z.string().min(1).optional(),
    langs: z.array(z.string()).max(3).optional(),
    selfLabels: z.array(z.string()).optional(),
  })
  .refine((d) => !(d.embed && d.pendingUploadId), {
    message: 'Provide at most one audio source: embed or pendingUploadId',
    path: ['pendingUploadId'],
  })
  .refine((d) => d.text.trim().length > 0 || !!d.embed || !!d.pendingUploadId, {
    message: 'Reply must have text or an audio embed',
    path: ['text'],
  });
export type CreateReplyRequest = z.infer<typeof CreateReplyRequestSchema>;

/**
 * Composed response view for `GET /api/v1/prompts` and
 * `GET /api/v1/prompts/:postId` on the Vox Pop BFF (Stream 4 F2, "read
 * composition"). Extends Antiphony's own `AudioPostView` with the one piece
 * of Vox Pop app-enrichment that's actually load-bearing for an inbox list —
 * `replyCount`/`lastReplyAt` — merged in by post id from the BFF's own
 * `prompt_app_state` row (see
 * `apps/vox-pop-api/src/adapters/outbound/postgres/prompt-app-state.ts`).
 *
 * Deliberately does NOT carry the legacy `PromptView`'s CRM/AI fields
 * (transcript summary, sentiment, social video, notes) — that merge is
 * F4-scoped (app-enrichment re-keyed by post URI, not yet built) and
 * prejudging its shape here would bake in a guess. `replyCount` is a plain
 * BFF-owned counter, not part of that cluster, so it's safe to ship now.
 */
export const PromptSummaryViewSchema = AudioPostViewSchema.extend({
  replyCount: z.number().int().min(0).default(0),
  lastReplyAt: TimestampSchema.optional(),
});
export type PromptSummaryView = z.infer<typeof PromptSummaryViewSchema>;

export const CreatePromptRequestSchema = z.object({
  // Bounds chosen so the public prompt hero never needs to clip: title +
  // description sit between the two dots inside an h-dvh, overflow-hidden
  // layout. 80/200 keeps typical content to a few lines on short phones.
  // (Record-level schema stays unbounded so any pre-existing longer values
  // still read cleanly — this only gates new writes.)
  title: z.string().min(3).max(80),
  description: z.string().max(200).optional(),
  audioUrl: httpsUrl().or(z.literal('')),
  setAsGreeting: z.union([z.boolean(), z.string().transform(val => val === 'true')]).optional(),
  /** Explicit org context override (normally inferred from auth.currentOrg) */
  orgId: z.string().nullable().optional(),
});

export const UpdateProfileRequestSchema = z.object({
  handle: z.string().min(3).max(20).regex(/^[a-zA-Z0-9_]+$/).optional(),
  displayName: z.string().max(50).optional(),
  bio: z.string().max(160).optional(),
  avatarUrl: httpsUrl().nullable().optional(),
  usageIntent: z.string().max(200).nullable().optional(),
  /**
   * Personal website surfaced on the public profile. Accepts a URL, empty
   * string, or null from the client; normalizes empty string → null so the
   * value stored on `UserRecord` (which requires `.url() | null`) round-trips
   * cleanly through `UserRecordSchema.parse` on subsequent reads.
   */
  website: z.union([httpsUrl(), z.literal(''), z.null()])
    .optional()
    .transform((v) => (v === '' ? null : v)),
  /** Up to 5 public links (label + URL) shown under the bio. */
  links: z.array(z.object({
    label: z.string().min(1).max(40),
    url: httpsUrl(),
  })).max(5).optional(),
  /** When true, surfaces the linked Bluesky identity on the public profile. */
  showBlueskyPublicly: z.boolean().optional(),
});

/**
 * A device the viewer can be pushed to. Two transports:
 *
 * - `expo`: an Expo push token from the mobile app (`ExponentPushToken[...]`).
 * - `web`: a browser Web Push subscription. `token` is the push service
 *   endpoint (always https) and `keys` are the `p256dh` / `auth` values from
 *   `PushSubscription.toJSON()`.
 *
 * The kind is explicit rather than sniffed from the token, because a token of
 * the wrong kind is accepted at registration and only fails at send time, per
 * message, where nothing is watching.
 */
/**
 * The push services browsers actually hand out endpoints for: FCM (Chrome,
 * Edge, most Chromium), Mozilla autopush (Firefox), WNS (legacy Edge) and
 * Apple (Safari).
 *
 * An allowlist because the BFF POSTs to whatever endpoint is registered, on
 * every reply, from its own network position. "Any https URL" made that a
 * request-forgery primitive any signed-in user could aim at any host.
 */
const PUSH_SERVICE_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'];
const PUSH_SERVICE_HOST_SUFFIXES = ['.push.services.mozilla.com', '.notify.windows.com', '.push.apple.com'];

/** Is `endpoint` an https URL on a known Web Push service, with no port or credentials? */
export function isKnownPushServiceEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') return false;
  const host = url.hostname.toLowerCase();
  return PUSH_SERVICE_HOSTS.includes(host) || PUSH_SERVICE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

export const PushDeviceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('expo'),
    token: z.string().regex(/^Expo(nent)?PushToken\[[^\]]+\]$/, 'Not an Expo push token').max(512),
  }),
  z.object({
    kind: z.literal('web'),
    // https only: push services are https, and `httpsUrl()` also lets http through.
    token: httpsUrl().refine((u) => u.startsWith('https://') && u.length <= 2048, {
      message: 'Endpoint must be an https URL of at most 2048 characters',
    }).refine(isKnownPushServiceEndpoint, {
      message: 'Endpoint must be on a known Web Push service',
    }),
    keys: z.object({
      p256dh: z.string().min(1).max(256),
      auth: z.string().min(1).max(64),
    }),
  }),
]);
export type PushDevice = z.infer<typeof PushDeviceSchema>;
export type PushDeviceKind = PushDevice['kind'];

/** Identifies one registered device without its keys (disable / status). */
export const PushDeviceRefSchema = z.object({
  kind: z.enum(['expo', 'web']),
  token: z.string().min(1).max(2048),
});

export const BadgeResetRequestSchema = z.object({
  type: z.enum(['new_replier', 'unread_reply'])
});

// Organization management
export const CreateOrgRequestSchema = z.object({
  name: z.string().min(3).max(50),
  slug: z.string().min(3).max(30).regex(/^[a-z0-9-]+$/),
  avatarUrl: httpsUrl().optional(),
  websiteUrl: httpsUrl().optional(),
  // 500 chars — enough for a multi-sentence blurb, prevents multi-MB writes.
  description: z.string().max(500).optional(),
});

export const UpdateOrgRequestSchema = z.object({
  // NOT nullable: `OrganizationRecordSchema.name`/`description` are non-null,
  // and `updateOrganization` only filters `undefined` — a `null` here would be
  // written through and then fail every subsequent `OrganizationRecordSchema.parse`.
  name: z.string().min(3).max(50).optional(),
  slug: z.string().min(3).max(30).regex(/^[a-z0-9-]+$/).optional(),
  // 500 chars — matches CreateOrgRequestSchema.description.
  description: z.string().max(500).optional(),
  avatarUrl: httpsUrl().nullable().optional(),
  websiteUrl: httpsUrl().nullable().optional(),
  billingEmail: z.email().nullable().optional(),
  // 253 chars — the DNS spec maximum for a fully-qualified domain name.
  domain: z.string().max(253).nullable().optional(),
});

export const CreateOrgInviteRequestSchema = z.object({
  email: z.email(),
  role: z.enum(['admin', 'member']),
});

export const UpdateMemberRoleRequestSchema = z.object({
  role: z.enum(['admin', 'member']),
});

export const SwitchOrgRequestSchema = z.object({
  /** orgId to switch to, or null to switch to personal context */
  orgId: z.string().nullable(),
});

// Connector-config primitive (Plan B) — uniform control-plane write shapes.
// `connectorType` comes from the path, `ownerId` from auth, the server stamps
// `createdAt`/`updatedAt`, and `status` is connector-reported (NOT user-writable
// — letting a client set it would let them fake e.g. a 'verified' state) — so
// all are omitted from the wire shapes. The sanctioned status-write path is the
// connector-side `ConnectorConfigService.reportStatus`. `settings` stays an
// opaque blob (the connector validates its own shape).
export const ConnectorConfigInputSchema = ConnectorConfigRecordSchema.omit({
  connectorType: true,
  ownerId: true,
  status: true,
  createdAt: true,
  updatedAt: true,
});

// In Zod 4, .partial() on schemas with .default(...) retains the defaults.
// For PATCH /config updates, omitted fields must not be defaulted to empty/false.
export const ConnectorConfigUpdateSchema = z.object({
  settings: z.record(z.string(), z.unknown()).optional(),
  secretRef: z.string().nullable().optional(),
  enabled: z.boolean().optional(),
});

// People enrichment (tier-2, served by the BFF's /api/v1/people routes).
// Per-viewer CRM notes/tags/label + merge. Bounds mirror the legacy inline
// schema in core-api's people.ts notes route (notes ≤10K; ≤50 tags, each ≤64
// chars). Every field optional so partial merge-writes don't clobber the others.
export const PersonNotesUpdateSchema = z.object({
  // NOT nullable: `PersonEnrichmentRecordSchema.notes`/`displayName` are
  // non-null and `setNotes` passes the update straight through. Clearing is
  // done with '' (see the comment below), not `null`.
  notes: z.string().max(10_000).optional(),
  tags: z.array(z.string().max(64)).max(50).optional(),
  // The viewer's own label for this person. Merge-write like the others:
  // omitting it leaves the stored label alone; sending '' clears it.
  displayName: z.string().max(120).optional(),
});

// Identity-merge: declare `alternateUid` to be the same person as the target
// uid in the path. Viewer-scoped; collapses the alternate into the primary in
// the People read-path.
export const PersonMergeRequestSchema = z.object({
  alternateUid: z.string().min(1),
});

// Screening allowlist (consumer-call-app § 5). Server stamps id/ownerId/
// createdAt and sets source='manual' for API-created rules (contact-sync /
// callback writers go through the service directly). `expiresAt` accepts an
// ISO string or epoch-ms; null/omitted = permanent. The `.refine` rejects
// unparseable dates at the request boundary (a clean 400 with a clear
// message) rather than letting them surface as a generic Validation Error
// from deep in TimestampSchema when the service re-parses.
export const ScreeningRuleInputSchema = z.object({
  e164: z.string().regex(/^\+[1-9]\d{6,14}$/, 'Must be an E.164 phone number'),
  label: z.string().max(120).nullable().optional(),
  action: z.enum(['allow', 'screen']),
  expiresAt: z
    .union([z.string(), z.number()])
    .nullable()
    .optional()
    .refine((v) => v == null || !Number.isNaN(new Date(v).getTime()), {
      message: 'Must be a valid ISO date string or epoch-ms timestamp',
    }),
});
export const ScreeningRuleUpdateSchema = ScreeningRuleInputSchema.partial();

// Phone OTP & Authentication (HTTP-based auth for apps/public and public surfaces)
export const SendOtpRequestSchema = z.object({
  /** E.164 phone number (e.g., "+15551234567") */
  phoneNumber: z.string().regex(/^\+[1-9]\d{6,14}$/, 'Must be a valid E.164 phone number'),
  /** Cloudflare Turnstile bot-protection token */
  captchaToken: z.string().max(2048).optional(),
});
export type SendOtpRequest = z.infer<typeof SendOtpRequestSchema>;

export const SendOtpResponseSchema = z.object({
  /** Verification status (e.g. 'pending') */
  status: z.string(),
  phoneNumber: z.string(),
});
export type SendOtpResponse = z.infer<typeof SendOtpResponseSchema>;

export const VerifyOtpRequestSchema = z.object({
  /** E.164 phone number */
  phoneNumber: z.string().regex(/^\+[1-9]\d{6,14}$/, 'Must be a valid E.164 phone number'),
  /** 6-digit numeric verification code */
  code: z.string().regex(/^\d{6}$/, 'Must be a 6-digit verification code'),
});
export type VerifyOtpRequest = z.infer<typeof VerifyOtpRequestSchema>;

export const VerifyOtpResponseSchema = z.object({
  /**
   * A **responder**-audience session JWT, verified offline.
   *
   * This pair was added to the BFF's own route schema in collapse phase 2 but
   * not here, so `@vox-pop/shared` — the package whose entire job is to be the
   * one shape both sides agree on — described a response the server had already
   * stopped sending. It typechecked on both sides because each end validated
   * against a different schema, which is the failure mode a shared codec exists
   * to prevent. Worth remembering now that the drift has been repaired: it is
   * the *server's* route schema that must be edited in lockstep with this one,
   * and nothing enforces that but attention.
   *
   * A `sessionToken` field carrying the opaque `vps_` bearer sat above this one
   * until phase 4 deleted the credential.
   *
   * There is deliberately no refresh token; see `SESSION_POLICY`.
   */
  accessToken: z.string().min(1),
  /** ISO 8601 expiry of `accessToken`. Responder tier: 12 hours out. */
  accessExpiresAt: z.string().min(1),
  /** User self-profile view */
  user: ProfileViewSelfSchema,
});
export type VerifyOtpResponse = z.infer<typeof VerifyOtpResponseSchema>;

/**
 * Response codec for the BFF's `POST /api/v1/system/auth/session` and its
 * `/refresh` sibling — the wire contract between apps/web's server and the BFF.
 *
 * ## Why this exists, in one sentence
 *
 * Credential collapse renamed these fields (`sessionJwt` → `accessToken`,
 * `sessionExpiresAt` → `accessExpiresAt`) in the same commit on both sides of a
 * boundary between two **independently deployed** services, and nothing checked
 * the shape at runtime — so when apps/web shipped ahead of the BFF, every login
 * read `accessToken` off a body that still said `sessionJwt`, got `undefined`,
 * and wrote an **empty `__session` cookie**. The login reported success, the RSC
 * gate then refused the empty credential, and the user bounced back to /login
 * with no error anywhere.
 *
 * Note precisely what let that through: apps/web *did* guard the response, but
 * on `refreshToken` — a field both the old and new shapes carry — so the guard
 * passed while the field that actually matters was missing. A hand-written
 * check on one field is not a shape check, which is the entire argument for
 * putting the codec here instead.
 *
 * `VerifyOtpResponseSchema` above records the same failure from the other
 * direction (a codec that existed but drifted). The lesson is identical and
 * bears repeating: **the BFF's route and this schema must move together**, and
 * the thing that enforces it is that both ends now parse against this object.
 */
export const SessionMintResponseSchema = z.object({
  /**
   * The session JWT. `min(1)` is the load-bearing part — an absent or empty
   * access token is precisely the state that must fail loudly at the mint
   * rather than silently become a cookie.
   */
  accessToken: z.string().min(1),
  /** ISO 8601 expiry of `accessToken`. Creator tier: 15 minutes out. */
  accessExpiresAt: z.string().min(1),
  /**
   * Optional on the wire because the responder tier has none (`SESSION_POLICY`
   * sets `refreshTtlSeconds: null`). apps/web is always a creator and checks
   * for it separately; the schema says what the endpoint says.
   */
  refreshToken: z.string().min(1).optional(),
  refreshExpiresAt: z.string().min(1).optional(),
  /** Which privilege tier both tokens were minted for. */
  audience: z.enum(['creator', 'responder']).optional(),
});
export type SessionMintResponse = z.infer<typeof SessionMintResponseSchema>;

// ===========================================================================
// Admin console (specs/admin-dashboard.md)
// ===========================================================================

/**
 * One upstream's health reading, as the Overview screen's dots render it.
 *
 * `latencyMs` is present on failures too — a probe that fails at the 2s timeout
 * and one that fails at 4ms with a refused connection are different incidents,
 * and the number is what tells them apart from the screen instead of the logs.
 */
export const AdminUpstreamHealthSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().int().min(0),
  /** Present only when `ok` is false. The message, never a stack. */
  error: z.string().optional(),
  /**
   * True when this reading describes the local Antiphony **stub** rather than a
   * real platform (`VOXPOP_ANTIPHONY_STUB`, which `dev:stack` sets). Reported
   * rather than hidden: a green dot for a service that isn't running is how an
   * operator learns to trust a tile that cannot be trusted.
   */
  stub: z.boolean().optional(),
});
export type AdminUpstreamHealth = z.infer<typeof AdminUpstreamHealthSchema>;

/**
 * The enrichment pipeline band — the reason the Overview screen is worth
 * building. `pending` and `stuck` overlap by construction (stuck records are a
 * subset of pending ones); the console labels them that way.
 */
export const AdminPipelineCountsSchema = z.object({
  pending: z.number().int().min(0),
  stuck: z.number().int().min(0),
  /**
   * Pending replies whose latest attempt failed and will be retried.
   * Optional only because the BFF and web deploy separately: a web build that
   * required it would fail to parse an older BFF's overview and lose the whole
   * screen. The console hides the tile until the count arrives.
   */
  retrying: z.number().int().min(0).optional(),
  scoredRecently: z.number().int().min(0),
  errors: z.number().int().min(0),
  gated: z.number().int().min(0),
});
export type AdminPipelineCounts = z.infer<typeof AdminPipelineCountsSchema>;

/**
 * The volume band (`specs/admin-dashboard.md` § 6.1 band 3, § 6.6): Antiphony's
 * tenancy-wide counts beside what the app layer knows, so a gap between the two
 * is visible. Drift detection is the point, more than the totals themselves.
 */
export const AdminVolumeSchema = z.object({
  /**
   * `dev.antiphony.tenant.getStats`, as upstream answered it, unchanged: the
   * pinned upstream schema, not a restatement. Cached by the BFF for about a
   * minute (upstream rate-limits the method), so `asOf` can trail
   * `generatedAt`.
   */
  antiphony: TenantStatsSchema,
  /**
   * The app layer's own counts, for comparison. Only what an existing read
   * already produces: `replies` is every `reply_enrichments` row, counted in
   * the pipeline band's scan. Null when that scan did not answer. There is no
   * app-layer prompt or user count here; § 6.5 explains why a prompt count
   * from `prompt_app_state` would be an undercount.
   */
  appLayer: z
    .object({
      replies: z.number().int().min(0),
    })
    .nullable(),
  /** True when the counts came from the local Antiphony stub (`VOXPOP_ANTIPHONY_STUB`). */
  stub: z.boolean().optional(),
});
export type AdminVolume = z.infer<typeof AdminVolumeSchema>;

/**
 * `GET /api/v1/admin/overview`.
 *
 * **`pipeline` is nullable, and that is the contract, not an oversight.** Null
 * means the store could not answer. Zeroes would read as "nothing is queued,
 * all is well" — the single most misleading thing this screen could say during
 * an outage — so the unavailable case gets its own value and the UI renders it
 * as unavailable.
 */
export const AdminOverviewSchema = z.object({
  generatedAt: z.string().min(1),
  health: z.object({
    antiphony: AdminUpstreamHealthSchema,
    /**
     * Neon. Named outright rather than reported as a `storeKind` discriminator:
     * Postgres is the only store, so there is no store *choice* for this field
     * to describe.
     */
    database: AdminUpstreamHealthSchema,
  }),
  pipeline: AdminPipelineCountsSchema.nullable(),
  /**
   * Null when Antiphony's stats could not be read, for the same reason
   * `pipeline` is: unavailable must not read as zero. Optional as well because
   * the BFF and web deploy separately, and a web build that required it would
   * fail to parse an older BFF's overview and lose the whole screen.
   */
  volume: AdminVolumeSchema.nullable().optional(),
  /**
   * The cutoffs the tiles were computed with, echoed so the UI can label them
   * ("stuck > 1h") from the server's definition rather than repeating the
   * constants somewhere they can drift out of agreement.
   */
  windows: z.object({
    stuckAfterMinutes: z.number().positive(),
    scoredWithinHours: z.number().positive(),
  }),
});
export type AdminOverview = z.infer<typeof AdminOverviewSchema>;

/**
 * `GET /api/v1/admin/me` — who the console thinks you are.
 *
 * Serves two jobs at once, which is why it exists at all: it is the layout's
 * gate (a 404 means "not an admin", and the route group renders nothing), and
 * it supplies the actor handle for the persistent `ADMIN — <handle>` strip.
 * Splitting those into two calls would mean two round trips to draw one banner.
 */
export const AdminIdentitySchema = z.object({
  /** The acting admin's verified DID — the identity the audit log records. */
  did: z.string().min(1),
  /** The user id the session is keyed on, for joining to app data. */
  uid: z.string().min(1),
  /** The operator's Vox Pop handle, when they have a profile. Null otherwise —
   *  a staff DID need not correspond to a Vox Pop account. */
  handle: z.string().nullable(),
});
export type AdminIdentity = z.infer<typeof AdminIdentitySchema>;

/**
 * One `admin_audit` row, as the Audit screen reads it (`specs/admin-dashboard.md` § 7).
 *
 * `result` is null while an action's outcome has not been recorded — the row is
 * written BEFORE the action runs so that a failed audit write can still refuse
 * it, and the outcome is filled in after. A row that stays null means the
 * process died or the fill failed, and the screen says so rather than hiding it.
 */
export const AdminAuditEntrySchema = z.object({
  id: z.string().min(1),
  actorDid: z.string().min(1),
  action: z.string().min(1).max(64),
  targetType: z.enum(['user', 'post', 'system']),
  targetId: z.string().max(256),
  reason: z.string().min(1).max(500),
  requestId: z.string(),
  params: z.record(z.string(), z.unknown()).nullable(),
  result: z.record(z.string(), z.unknown()).nullable(),
  createdAt: z.string().min(1),
});
export type AdminAuditEntry = z.infer<typeof AdminAuditEntrySchema>;

/** `GET /api/v1/admin/audit` — newest first, cursor-paged. */
export const AdminAuditPageSchema = z.object({
  items: z.array(AdminAuditEntrySchema),
  nextCursor: z.string().nullable(),
});
export type AdminAuditPage = z.infer<typeof AdminAuditPageSchema>;

/**
 * The typed justification every console mutation requires (§ 9) — the field
 * that makes the audit log worth reading six months later.
 */
export const AdminReasonSchema = z.string().trim().min(1).max(500);

/**
 * `POST /api/v1/admin/ops/enrichment-sweep`. `limit` and `concurrency` carry
 * the same bounds as the system route's `SweepBodySchema`.
 */
export const AdminSweepRequestSchema = z.strictObject({
  reason: AdminReasonSchema,
  limit: z.number().int().min(1).max(500).optional(),
  concurrency: z.number().int().min(1).max(20).optional(),
});
export type AdminSweepRequest = z.infer<typeof AdminSweepRequestSchema>;

/** The sweep's counts, verbatim from `runEnrichmentSweep` (§ 6.4). */
export const AdminSweepResultSchema = z.object({
  examined: z.number().int().min(0),
  scored: z.number().int().min(0),
  alreadyComplete: z.number().int().min(0),
  stillPending: z.number().int().min(0),
  unavailable: z.number().int().min(0),
  errors: z.number().int().min(0),
  notConfigured: z.number().int().min(0),
  gated: z.number().int().min(0),
  durationMs: z.number().int().min(0),
});
export type AdminSweepResult = z.infer<typeof AdminSweepResultSchema>;

/** `POST /api/v1/admin/ops/replies/:postId/reenrich`. */
export const AdminReenrichRequestSchema = z.strictObject({
  reason: AdminReasonSchema,
  /** Re-score a reply that is already `complete`. Otherwise a no-op for it. */
  force: z.boolean().optional(),
});
export type AdminReenrichRequest = z.infer<typeof AdminReenrichRequestSchema>;

/** One reply-enrichment attempt's outcome — `EnrichmentOutcome`, as data. */
export const AdminReenrichResultSchema = z.object({
  status: z.enum([
    'scored',
    'pending',
    'unavailable',
    'already-complete',
    'not-configured',
    'gated',
    'error',
  ]),
  reason: z.string().optional(),
  message: z.string().optional(),
});
export type AdminReenrichResult = z.infer<typeof AdminReenrichResultSchema>;

/** The queue statuses the Ops screen can list. */
export const AdminEnrichmentQueueStatusSchema = z.enum(['pending', 'error', 'gated']);
export type AdminEnrichmentQueueStatus = z.infer<typeof AdminEnrichmentQueueStatusSchema>;

/**
 * `GET /api/v1/admin/ops/replies?status=` — the replies behind an Overview
 * tile, so an operator can see *which* ones and re-run one.
 */
export const AdminEnrichmentQueueItemSchema = z.object({
  postId: z.string().min(1),
  aiStatus: z.string(),
  aiError: z.string().nullable(),
  aiAttemptedAt: z.string().nullable(),
});
export type AdminEnrichmentQueueItem = z.infer<typeof AdminEnrichmentQueueItemSchema>;

export const AdminEnrichmentQueueSchema = z.object({
  status: AdminEnrichmentQueueStatusSchema,
  items: z.array(AdminEnrichmentQueueItemSchema),
});
export type AdminEnrichmentQueue = z.infer<typeof AdminEnrichmentQueueSchema>;

/**
 * One row of the console's user search (`specs/admin-dashboard.md` § 6.2).
 *
 * The phone number is **masked** (`+1 ••• ••• 4821`). The full value never
 * leaves the BFF on this surface; revealing it is its own audited action (§ 10).
 */
export const AdminUserSummarySchema = z.object({
  uid: z.string().min(1),
  handle: z.string().nullable(),
  displayName: z.string().nullable(),
  maskedPhone: z.string().nullable(),
  blueskyHandle: z.string().nullable(),
  did: z.string().nullable(),
  /** The user's plan — not an org plan, not a number kind. */
  tier: z.string(),
  /**
   * `active`, `disabled` (an operator's reversible block) or `deactivated` (the
   * user deleted their account). Neither of the last two is hidden here.
   */
  status: z.string(),
  createdAt: z.string().min(1),
});
export type AdminUserSummary = z.infer<typeof AdminUserSummarySchema>;

/** `POST /api/v1/admin/users/:uid/disable`. `disabled: false` re-enables. */
export const AdminUserDisableRequestSchema = z.strictObject({
  disabled: z.boolean(),
  reason: AdminReasonSchema,
});
export type AdminUserDisableRequest = z.infer<typeof AdminUserDisableRequestSchema>;

/**
 * What the disable did. `changed` is false when the account was already in
 * that state; a repeat disable still signs the account out everywhere.
 */
export const AdminUserDisableResultSchema = z.object({
  status: z.enum(['active', 'disabled']),
  changed: z.boolean(),
  sessionsRevoked: z.boolean(),
});
export type AdminUserDisableResult = z.infer<typeof AdminUserDisableResultSchema>;

/** An operator takedown on a prompt (`specs/admin-dashboard.md` § 8). */
export const AdminModerationSchema = z.object({
  hiddenAt: z.string().min(1),
  reason: z.string().nullable(),
  /** The DID of the operator who hid it. */
  by: z.string().nullable(),
});
export type AdminModeration = z.infer<typeof AdminModerationSchema>;

/** One prompt in a Content list — app-layer fields only, no Antiphony read. */
export const AdminContentItemSchema = z.object({
  postId: z.string().min(1),
  replyCount: z.number().int().min(0),
  lastReplyAt: z.string().nullable(),
  /** The owner's own `live` / `archived`. Independent of `hidden`. */
  status: z.enum(['live', 'archived']),
  hidden: AdminModerationSchema.nullable(),
});
export type AdminContentItem = z.infer<typeof AdminContentItemSchema>;

/** `GET /api/v1/admin/content?filter=hidden|recent`. */
export const AdminContentListSchema = z.object({
  filter: z.enum(['hidden', 'recent']),
  items: z.array(AdminContentItemSchema),
  nextCursor: z.string().nullable(),
});
export type AdminContentList = z.infer<typeof AdminContentListSchema>;

/** `GET /api/v1/admin/content/:postId` — one prompt, canonical fields joined in. */
export const AdminContentDetailSchema = AdminContentItemSchema.extend({
  authorId: z.string().min(1),
  authorHandle: z.string().nullable(),
  title: z.string().nullable(),
  text: z.string(),
  createdAt: z.string().nullable(),
  audioUrl: z.string().nullable(),
  transcript: z.string().nullable(),
  transcribe: z.string().nullable(),
});
export type AdminContentDetail = z.infer<typeof AdminContentDetailSchema>;

/** `POST /api/v1/admin/content/:postId/visibility`. */
export const AdminContentVisibilityRequestSchema = z.strictObject({
  hidden: z.boolean(),
  reason: AdminReasonSchema,
});
export type AdminContentVisibilityRequest = z.infer<typeof AdminContentVisibilityRequestSchema>;

export const AdminContentVisibilityResultSchema = z.object({
  postId: z.string().min(1),
  hidden: z.boolean(),
});
export type AdminContentVisibilityResult = z.infer<typeof AdminContentVisibilityResultSchema>;

/** `GET /api/v1/admin/users?q=`. `mode` says how the input was read. */
export const AdminUserSearchSchema = z.object({
  mode: z.enum(['recent', 'phone', 'did', 'handle']),
  items: z.array(AdminUserSummarySchema),
  nextCursor: z.string().nullable(),
});
export type AdminUserSearch = z.infer<typeof AdminUserSearchSchema>;

/**
 * `GET /api/v1/admin/users/:uid` — the composed support view (§ 6.2).
 *
 * **Every section after `identity` is nullable, and null means "unavailable"**
 * — that one source failed to answer. Each degrades on its own rather than
 * failing the page, so an Antiphony outage costs the posts section and nothing
 * else.
 */
export const AdminUserDetailSchema = z.object({
  identity: AdminUserSummarySchema.extend({
    tierSource: z.string().nullable(),
    tierGrantedAt: z.string().nullable(),
    tierGrantedBy: z.string().nullable(),
    lastSeenAt: z.string().nullable(),
  }),
  orgs: z
    .array(
      z.object({
        orgId: z.string(),
        name: z.string(),
        slug: z.string(),
        role: z.string(),
        joinedAt: z.string(),
      }),
    )
    .nullable(),
  telephony: z
    .object({
      /** The telephony connector's lifecycle state, or null when never configured. */
      connectorState: z.string().nullable(),
      connectorDetail: z.string().nullable(),
      enabled: z.boolean().nullable(),
      hasSip: z.boolean(),
      defaultPromptId: z.string().nullable(),
      extensionCount: z.number().int().min(0),
    })
    .nullable(),
  /** A count, never the rules themselves (§ 10): a blocklist is high-sensitivity. */
  screeningRuleCount: z.number().int().min(0).nullable(),
  /**
   * The creator's canonical prompts from Antiphony, newest first, read with
   * this uid as the acting actor (§ 6.5) — the records as the creator sees them.
   */
  prompts: z
    .array(
      z.object({
        postId: z.string(),
        title: z.string().nullable(),
        text: z.string(),
        createdAt: z.string().nullable(),
        transcribe: z.string().nullable(),
      }),
    )
    .nullable(),
});
export type AdminUserDetail = z.infer<typeof AdminUserDetailSchema>;
