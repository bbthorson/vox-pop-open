import { z } from 'zod';
import { TenantStatsSchema } from './types/stats';
import { ProcessingHealthSchema, RedriveProcessingResultSchema } from './types/processing-health';
import { ReportReasonSchema, ReportSubjectTypeSchema } from './types/reports';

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
  /**
   * Every scored reply, all time. Optional for the same deploy-skew reason as
   * `retrying`: the console omits the all-time figure until the count arrives.
   */
  scored: z.number().int().min(0).optional(),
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
  /**
   * Open content reports, or null when the count could not be read. Optional
   * for the same deploy-order reason as `volume`.
   */
  openReports: z.number().int().min(0).nullable().optional(),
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
 * `GET /api/v1/admin/ops/processing` — Antiphony's processing health for this
 * tenant (`dev.antiphony.tenant.getProcessingHealth`), passed through.
 *
 * The audio pipeline (denoise, trim, transcribe) runs upstream, so its health
 * is upstream's to report. Distinct from the reply queues above, which are
 * this app's own scoring backlog.
 *
 * `health` is null when Antiphony could not answer, with the reason beside it.
 * A 200 either way, as the Overview does for its bands: the screen is opened
 * during an incident, and must say what is wrong rather than fail to render.
 */
export const AdminProcessingHealthSchema = z.object({
  health: ProcessingHealthSchema.nullable(),
  unavailableReason: z.string().optional(),
});
export type AdminProcessingHealth = z.infer<typeof AdminProcessingHealthSchema>;

/** `POST /api/v1/admin/ops/processing/:postId/redrive`. */
export const AdminRedriveRequestSchema = z.strictObject({
  reason: AdminReasonSchema,
  /**
   * Also re-run stages that failed. Spends again on a billable stage (denoise
   * is a paid ElevenLabs call), which is why it is a separate, explicit choice.
   */
  retryFailed: z.boolean().optional(),
});
export type AdminRedriveRequest = z.infer<typeof AdminRedriveRequestSchema>;

/** Whether a job was queued, and the post's stage statuses afterwards. */
export const AdminRedriveResultSchema = RedriveProcessingResultSchema;
export type AdminRedriveResult = z.infer<typeof AdminRedriveResultSchema>;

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

/**
 * `POST /api/v1/admin/users/:uid/erase`. `confirm` is the account's handle
 * (with or without the `@`) or, for an account without one, its uid: the
 * console makes the operator type it, and the route checks it, so a stray
 * request or a mis-clicked row cannot erase anyone.
 */
export const AdminUserEraseRequestSchema = z.strictObject({
  confirm: z.string().trim().min(1).max(256),
  reason: AdminReasonSchema,
});
export type AdminUserEraseRequest = z.infer<typeof AdminUserEraseRequestSchema>;

/** What the erasure removed — `eraseAccount`'s report, which the audit row also holds. */
export const AdminUserEraseResultSchema = z.object({
  auditId: z.string().min(1),
  deletedPosts: z.number().int().min(0),
  deletedPrompts: z.number().int().min(0),
  keptReplies: z.number().int().min(0),
  spaces: z.object({
    deleted: z.number().int().min(0),
    absent: z.number().int().min(0),
    keptNonEmpty: z.number().int().min(0),
  }),
  avatarsDeleted: z.number().int().min(0),
  /** Replies still on an org's group host, which the hourly sweep keeps retrying. */
  pendingHostDeletes: z.number().int().min(0),
  /** Prompts to one person that they sent or were sent. */
  privatePromptsDeleted: z.number().int().min(0),
  rows: z.record(z.string(), z.number().int().min(0)),
});
export type AdminUserEraseResult = z.infer<typeof AdminUserEraseResultSchema>;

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
  /**
   * What put a prompt with no replies on the "Recently active" list: the row
   * exists because of a view, a listen or an owner change. Reach counts are
   * null when never counted and advisory always. All three are optional so a
   * web build ahead of the BFF still parses the list.
   */
  viewCount: z.number().int().min(0).nullable().optional(),
  listenCount: z.number().int().min(0).nullable().optional(),
  /** The row's last change of any kind; the "Recently active" order. */
  lastActivityAt: z.string().nullable().optional(),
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

/**
 * One reported thing in the Reports queue (`docs/moderation.md`): every open
 * report against it, folded together. Reports are anonymous, so a pile-on and a
 * single angry reader look alike except in `openCount`; the queue shows both.
 */
export const AdminReportGroupSchema = z.object({
  subjectType: ReportSubjectTypeSchema,
  subjectId: z.string().min(1),
  openCount: z.number().int().min(1),
  /** Open reports per reason; reasons nobody chose are absent. */
  reasons: z.partialRecord(ReportReasonSchema, z.number().int().min(1)),
  firstReportedAt: z.string().min(1),
  lastReportedAt: z.string().min(1),
  /** The newest few free-text details, newest first. Reporter-written: render as text. */
  details: z.array(z.string()),
  /** The current takedown, when the prompt is already hidden. */
  hidden: AdminModerationSchema.nullable(),
  /**
   * Set when this is a private prompt (`docs/decisions/private-prompts.md`): who
   * sent it. Operators can't play one, so the account is what they act on.
   */
  privateAuthorUid: z.string().nullable().default(null),
});
export type AdminReportGroup = z.infer<typeof AdminReportGroupSchema>;

/** `GET /api/v1/admin/reports` — open reports, oldest first: the queue drains from the front. */
export const AdminReportQueueSchema = z.object({
  items: z.array(AdminReportGroupSchema),
  nextCursor: z.string().nullable(),
});
export type AdminReportQueue = z.infer<typeof AdminReportQueueSchema>;

/**
 * `POST /api/v1/admin/reports/:subjectType/:subjectId/resolve`.
 *
 * `hide` takes the prompt down (the same flag as the Content screen's button)
 * and closes its reports; `dismiss` closes them and changes nothing else. Both
 * need a reason, which the audit log keeps.
 */
export const AdminReportResolveRequestSchema = z.strictObject({
  action: z.enum(['hide', 'dismiss']),
  reason: AdminReasonSchema,
});
export type AdminReportResolveRequest = z.infer<typeof AdminReportResolveRequestSchema>;

export const AdminReportResolveResultSchema = z.object({
  subjectType: ReportSubjectTypeSchema,
  subjectId: z.string().min(1),
  action: z.enum(['hide', 'dismiss']),
  /** How many open reports this closed. */
  resolved: z.number().int().min(0),
});
export type AdminReportResolveResult = z.infer<typeof AdminReportResolveResultSchema>;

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
