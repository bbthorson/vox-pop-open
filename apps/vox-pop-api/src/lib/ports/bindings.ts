import { r2StagedAudioStore } from '../../adapters/outbound/r2/staged-audio-store.js';
import { createMemoryStagedAudioStore } from '../../adapters/outbound/memory/staged-audio-store.js';
import { r2AvatarStore } from '../../adapters/outbound/r2/avatar-store.js';
import { createMemoryAvatarStore } from '../../adapters/outbound/memory/avatar-store.js';
import type { AvatarStore } from './avatar-store.js';
import { isProduction } from '../runtime-env.js';
import { isR2Configured } from '../r2.js';
import { postgresPendingUploadStore } from '../../adapters/outbound/postgres/pending-upload-store.js';
import { postgresIdempotencyStore } from '../../adapters/outbound/postgres/idempotency-store.js';
import { postgresRateLimitStore } from '../../adapters/outbound/postgres/rate-limit-store.js';
import type { PendingUploadStore, StagedAudioStore } from './pending-uploads.js';
import type { IdempotencyStore } from './idempotency.js';
import type { RateLimitStore } from './rate-limit.js';

// Wave 1 — both candidate implementations of each leaf adapter, plus the two
// storage-agnostic services they feed. See the Wave 1 section below.
import { logger } from '../logger.js';
import * as postgresPushTokens from '../../adapters/outbound/postgres/push-token-store.js';
import * as postgresPushReceipts from '../../adapters/outbound/postgres/push-receipt-store.js';
import * as postgresBadges from '../../adapters/outbound/postgres/user-badge-counters.js';
import * as postgresSip from '../../adapters/outbound/postgres/user-sip-enrichment.js';
import * as postgresPromptState from '../../adapters/outbound/postgres/prompt-app-state.js';
import * as postgresVoicemail from '../../adapters/outbound/postgres/voicemail-routing.js';
import { postgresConnectorConfigDependencies } from '../../adapters/outbound/postgres/connector-config-dependencies.js';
import { postgresScreeningDependencies } from '../../adapters/outbound/postgres/screening-dependencies.js';
import { ConnectorConfigService } from '@vox-pop/hosted/services/connector-config';
import { ScreeningService } from '@vox-pop/hosted/services/screening';
import type { ConnectorConfigDependencies } from '@vox-pop/hosted/ports/connector-config-dependencies';
import type { ScreeningRuleDependencies } from '@vox-pop/hosted/ports/screening-dependencies';
import type { PromptAppState, PromptStatus, ReachKind } from './prompt-app-state.js';
import type { VoicemailRouting } from './voicemail-routing.js';

// Wave 2 — enrichment and CRM. See the Wave 2 section below.
import {
    postgresReplyAppEnrichmentDependencies,
    getPromptEnrichmentRollups as postgresGetPromptEnrichmentRollups,
    setReplyRootPostId as postgresSetReplyRootPostId,
    type PromptEnrichmentRollup,
} from '../../adapters/outbound/postgres/reply-app-enrichment.js';
import { postgresPersonEnrichmentsDependencies } from '../../adapters/outbound/postgres/person-enrichments-dependencies.js';
import { postgresCallForwardingDependencies } from '../../adapters/outbound/postgres/call-forwarding-dependencies.js';
import * as postgresPeople from '../../adapters/outbound/postgres/people-projection.js';
import { ReplyAppEnrichmentService } from '@vox-pop/hosted/services/reply-app-enrichment';
import { PersonEnrichmentsService } from '@vox-pop/hosted/services/person-enrichments';
import { CallForwardingService } from '@vox-pop/hosted/services/call-forwarding';
import type { ReplyAppEnrichmentDependencies } from '@vox-pop/hosted/ports/reply-app-enrichment-dependencies';
import type { PersonEnrichmentsDependencies } from '@vox-pop/hosted/ports/person-enrichments-dependencies';
import type { CallForwardingDependencies } from '@vox-pop/hosted/ports/call-forwarding-dependencies';
import type { PersonRollup } from './people-projection.js';

// Wave 3 — auth state. See the Wave 3 section below.
import * as postgresRefreshTokens from '../../adapters/outbound/postgres/refresh-tokens.js';
import * as postgresApiKeys from '../../adapters/outbound/postgres/api-keys.js';
import * as postgresAtproto from '../../adapters/outbound/postgres/atproto-oauth-store.js';

// Wave 4 — identity and organizations. See the Wave 4 section below.
import * as postgresProfileRead from '../../adapters/outbound/postgres/user-profile-read.js';
import * as postgresIdentityWrite from '../../adapters/outbound/postgres/user-identity-write.js';
import * as postgresUserAuth from '../../adapters/outbound/postgres/user-auth.js';
import * as postgresDevFixtures from '../../adapters/outbound/postgres/dev-fixtures.js';
import { postgresOrganizationDependencies } from '../../adapters/outbound/postgres/organizations-dependencies.js';
import { OrganizationService } from '@vox-pop/hosted';
import type { OrganizationDependencies } from '@vox-pop/hosted';
import type { ProfileView } from 'shared/types/views';
import type { DevUserFixture } from '../../adapters/outbound/postgres/dev-fixtures.js';

// Admin console — the audit log. See the section at the bottom.
import * as postgresAdminAudit from '../../adapters/outbound/postgres/admin-audit-store.js';
import type { AdminAuditStart } from '../../adapters/outbound/postgres/admin-audit-store.js';
import type { AdminAuditEntry, PushDevice, PushDeviceKind } from 'shared/api-codecs';
import * as postgresAdminUsers from '../../adapters/outbound/postgres/admin-user-directory.js';

// Erasure — reply deletion and account erasure. See the section at the bottom.
import * as postgresErasure from '../../adapters/outbound/postgres/erasure-store.js';
import type { UserRowCounts } from '../../adapters/outbound/postgres/erasure-store.js';
import type {
    AdminOrgMembershipRow,
    AdminUserRow,
} from '../../adapters/outbound/postgres/admin-user-directory.js';

/**
 * The bindings in use — one per port in this directory.
 *
 * Same idea as `lib/identity/adapters.ts`: thin on purpose, and the point is
 * that the choice of implementation is *stated* somewhere rather than implied
 * by whichever module happened to import which. This is the file you edit to
 * change a backend.
 *
 * | Port | Binding | Where it's headed |
 * | :-- | :-- | :-- |
 * | `PendingUploadStore` | Postgres | Workers KV, if its native TTL is still wanted |
 * | `IdempotencyStore` | Postgres | stays Postgres |
 * | `RateLimitStore` | Postgres | **Durable Object** at Phase D — § 5 / § 11 |
 * | `StagedAudioStore` | **R2** `pending/…` | stays R2 |
 * | `AvatarStore` | **R2** `avatars/…` | stays R2 |
 *
 * § 5 had named Cloudflare primitives for two of the first three, and the reason
 * they landed on Postgres instead is ordering rather than disagreement: a
 * Durable Object is only addressable from inside a Worker, and the clean break
 * that makes Phase D possible needed them off Firebase first. See
 * `migrations/0006` and `lib/ports/rate-limit.ts`. Phase D can add the DO
 * without anything above these lines changing.
 *
 * ## There is no switch here any more
 *
 * For the whole of Phase C this file held a `pick(postgres, firebase)` at every
 * binding, choosing per call from `DATABASE_URL`. That seam did its job — every
 * adapter moved without a route handler, a service, or a schema changing — and
 * it is **gone**, along with `adapters/outbound/firebase/` and
 * `lib/firebase-admin.ts`.
 *
 * It had to go rather than merely stop being used. Both sides of every `pick()`
 * were *statically imported*, so `firebase-admin` was in the bundle whether or
 * not a call ever reached it — and `firebase-admin` does not run on workerd.
 * The switch was not a leftover; it was the blocker.
 *
 * Rollback is therefore git, not a `gcloud run services update`. That is a
 * genuine loss relative to what § 12 assumed, and it is the price of Phase D.
 *
 * ## Where the Postgres bindings go
 *
 * The driver and its connection config live in [`lib/neon.ts`](../neon.ts) — a
 * bootstrap rather than a binding. Implementations go in
 * `adapters/outbound/postgres/` and get their handle from `getSql()`, or
 * `getPool()` where a transaction has to be interactive. Blob stores go in
 * `adapters/outbound/r2/`, with an `adapters/outbound/memory/` twin wherever
 * local development would otherwise need a cloud credential.
 */

/**
 * Rows for parked recordings. 10-minute TTL, enforced on read by the caller —
 * see the expiry contract in `lib/ports/pending-uploads.ts`.
 */
export const pendingUploadStore: PendingUploadStore = {
    put: (...args) => postgresPendingUploadStore.put(...args),
    get: (...args) => postgresPendingUploadStore.get(...args),
    delete: (...args) => postgresPendingUploadStore.delete(...args),
};

/**
 * R2 objects for the parked bytes.
 *
 * The last binding in this file to leave Firebase, and the only one that never
 * sat behind the `DATABASE_URL` switch: bytes are not rows, so it needed its
 * own destination rather than a Postgres twin. Unconditional now — there is no
 * `pick()` here because there is no second implementation to pick.
 *
 * Not the BFF's only blob store, as this comment claimed until 2026-08-15:
 * `adapters/inbound/rest/users-avatar.ts` writes `avatars/…` directly, with no
 * port. That one is the harder migration — its objects are public and their
 * absolute URLs are persisted into `users.avatar_url`, so moving the bucket
 * rewrites rows rather than copying keys. See
 * `specs/future/cloudflare-migration.md` § 8.3.
 */
export const stagedAudioStore: StagedAudioStore = selectStagedAudioStore();

/**
 * R2 when it is configured; an in-process map when it is not and we are not in
 * production; a loud failure otherwise.
 *
 * This is the one binding in this file that does **not** fall back silently,
 * and the asymmetry is deliberate. Every other fallback here swaps one durable
 * store for another, so the worst case is "the migration did not happen".
 * This one's fallback is amnesia: a stage and a bind are two HTTP requests
 * minutes apart, and an isolate recycled in between would lose a recording the
 * visitor successfully made — reported to them as an expiry, with nothing in
 * the logs pointing at the store. A deploy that fails to boot is far cheaper,
 * which is the same argument `assertProductionKeyConfigured()` makes about the
 * session key.
 *
 * Selected once at import rather than per call, unlike `pick()`: this choice
 * cannot change without a redeploy, because it is a decision about the runtime
 * rather than about which of two databases holds a row.
 */
function selectStagedAudioStore(): StagedAudioStore {
    if (isR2Configured()) return r2StagedAudioStore;

    if (isProduction()) {
        throw new Error(
            'R2 is not configured and NODE_ENV=production. The staged-audio store has no durable ' +
                'fallback — set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY. See lib/r2.ts.',
        );
    }

    logger.warn(
        '[bindings] R2 is not configured — staged audio is IN MEMORY and will not survive a restart (dev only)',
    );
    return createMemoryStagedAudioStore();
}

/**
 * Stored profile avatars.
 *
 * R2 in production, an in-process map plus a dev-only serving route otherwise.
 * Same shape as `selectStagedAudioStore` above and refused in production for the
 * same reason — but the consequence here is worse, not better, which is easy to
 * get backwards. Losing a staged recording costs a visitor one re-record.
 * Losing an avatar store loses nothing at all *immediately*: the URL was already
 * persisted into `users.avatar_url`, so what breaks is every future render of a
 * row that still validates perfectly. There is no failing read to alert on —
 * § 8.3's first trap.
 */
export const avatarStore: AvatarStore = selectAvatarStore();

function selectAvatarStore(): AvatarStore {
    if (isR2Configured()) return r2AvatarStore;

    if (isProduction()) {
        throw new Error(
            'R2 is not configured and NODE_ENV=production. Avatars have no durable fallback — ' +
                'set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY. See lib/r2.ts.',
        );
    }

    logger.warn(
        '[bindings] R2 is not configured — avatars are IN MEMORY, served by /api/v1/dev-avatars (dev only)',
    );
    return createMemoryAvatarStore();
}

/** Idempotency-Key claims. 24-hour TTL, 15-minute processing timeout. */
export const idempotencyStore: IdempotencyStore = {
    claim: (...args) => postgresIdempotencyStore.claim(...args),
    complete: (...args) => postgresIdempotencyStore.complete(...args),
    release: (...args) => postgresIdempotencyStore.release(...args),
};

/**
 * The rate-limit counter.
 *
 * Read per call like everything else, which matters more here than elsewhere:
 * this is on every rate-limited request, and `middleware/rate-limit.ts` holds a
 * module-scoped circuit breaker that must not be bound to a store chosen at
 * import time.
 */
export const rateLimitStore: RateLimitStore = {
    hit: (...args) => postgresRateLimitStore.hit(...args),
};

// ===========================================================================
// Wave 1 — the seven leaf adapters
// ===========================================================================
//
// `specs/future/cloudflare-migration.md` § 6, Wave 1. These were the first
// adapters to get a Postgres implementation, and for a while this file chose
// between that and a Firebase twin per call. The twins are deleted and the
// choice is gone — see "There is no switch here any more" above — so what
// remains below is a plain re-export surface, kept because callers import from
// here rather than from an adapter directly.
//
// The wave headings stay. They are not describing a live mechanism any more,
// but they are how § 6, the migrations, and four backfill runbooks refer to
// these groups, and renaming them would orphan all of it.

// --- push_tokens -----------------------------------------------------------

export const registerPushDevice = (uid: string, device: PushDevice): Promise<void> =>
    postgresPushTokens.registerPushDevice(uid, device);

export const disablePushDevice = (uid: string, kind: PushDeviceKind, token: string): Promise<void> =>
    postgresPushTokens.disablePushDevice(uid, kind, token);

export const isPushDeviceRegistered = (uid: string, kind: PushDeviceKind, token: string): Promise<boolean> =>
    postgresPushTokens.isPushDeviceRegistered(uid, kind, token);

/** Every device for a push fan-out. Added with `incrementUnreadReplyCount` below. */
export const listPushDevices = (uid: string): Promise<PushDevice[]> =>
    postgresPushTokens.listPushDevices(uid);

export const deleteAllPushDevices = (uid: string): Promise<void> =>
    postgresPushTokens.deleteAllPushDevices(uid);

// --- push_receipts ---------------------------------------------------------

/** Expo tickets the sender keeps so the receipt sweep can prune late rejections. */
export const recordPushTickets = (uid: string, tickets: Array<{ ticketId: string; token: string }>): Promise<void> =>
    postgresPushReceipts.recordPushTickets(uid, tickets);

export const listDuePushTickets = (
    readyBefore: Date,
    expiredBefore: Date,
    limit: number,
): Promise<postgresPushReceipts.PendingPushTicket[]> =>
    postgresPushReceipts.listDuePushTickets(readyBefore, expiredBefore, limit);

export const deletePushTickets = (ticketIds: string[]): Promise<void> => postgresPushReceipts.deletePushTickets(ticketIds);

export const deleteExpiredPushTickets = (expiredBefore: Date): Promise<number> =>
    postgresPushReceipts.deleteExpiredPushTickets(expiredBefore);

// --- users badge counters --------------------------------------------------

export const resetBadgeCounter = (
    uid: string,
    type: Parameters<typeof postgresBadges.resetBadgeCounter>[1],
): Promise<void> => postgresBadges.resetBadgeCounter(uid, type);

/**
 * Add one to the unread-reply badge, returning the new count for the APNs
 * payload.
 *
 * This and `listPushDevices` above were added together, and for one reason:
 * `reply-notifications.ts` was reaching past this seam into Firestore for both
 * — incrementing a counter that `resetBadgeCounter` cleared in Postgres, and
 * reading tokens that `registerPushDevice` wrote to Postgres. Both failures were
 * silent. Wave 1 enumerated *adapters* and missed a *consumer* touching the
 * same collections, the same way § 6 mis-filed `call-forwarding` by size rather
 * than by what it reads.
 *
 * There is deliberately no `incrementBadgeCounter(uid, type)` generic to match
 * `resetBadgeCounter`'s shape: `new_replier` has a reset and no increment
 * anywhere in the tree, so a generic would advertise an operation that does not
 * exist. (That the new-replier badge is therefore always zero is a real but
 * separate bug — it predates this migration and is not Phase 1's to fix.)
 */
export const incrementUnreadReplyCount = (uid: string): Promise<number> =>
    postgresBadges.incrementUnreadReplyCount(uid);

// --- user_sip --------------------------------------------------------------

export const hasSipEnrichment = (uid: string): Promise<boolean> =>
    postgresSip.hasSipEnrichment(uid);

// --- prompt_app_state ------------------------------------------------------

export const getPromptAppStates = (postIds: string[]): Promise<Map<string, PromptAppState>> =>
    postgresPromptState.getPromptAppStates(postIds);

export const getPromptAppState = (postId: string): Promise<PromptAppState> =>
    postgresPromptState.getPromptAppState(postId);

export const setPromptStatus = (postId: string, status: PromptStatus): Promise<void> =>
    postgresPromptState.setPromptStatus(postId, status);

export const setPromptStatuses = (postIds: string[], status: PromptStatus): Promise<void> =>
    postgresPromptState.setPromptStatuses(postIds, status);

export const setPromptModeration = (
    ...args: Parameters<typeof postgresPromptState.setPromptModeration>
): Promise<void> => postgresPromptState.setPromptModeration(...args);

export const getPromptStateRow = (
    postId: string,
): ReturnType<typeof postgresPromptState.getPromptStateRow> =>
    postgresPromptState.getPromptStateRow(postId);

export const listPromptStates = (
    ...args: Parameters<typeof postgresPromptState.listPromptStates>
): ReturnType<typeof postgresPromptState.listPromptStates> =>
    postgresPromptState.listPromptStates(...args);

export const incrementPromptReplyCount = (rootPostId: string): Promise<void> =>
    postgresPromptState.incrementPromptReplyCount(rootPostId);

export const bumpPromptReach = (postId: string, kind: ReachKind): Promise<boolean> =>
    postgresPromptState.bumpPromptReach(postId, kind);

export const startPromptReach = (postId: string, kind: ReachKind): Promise<void> =>
    postgresPromptState.startPromptReach(postId, kind);

// --- user_app_state + voicemail_extensions ---------------------------------

export const getVoicemailRouting = (uid: string): Promise<VoicemailRouting> =>
    postgresVoicemail.getVoicemailRouting(uid);

export const setDefaultPrompt = (uid: string, postId: string | null): Promise<void> =>
    postgresVoicemail.setDefaultPrompt(uid, postId);

export const setPromptExtension = (
    uid: string,
    postId: string,
    extension: string | null,
): Promise<void> =>
    postgresVoicemail.setPromptExtension(uid, postId, extension);

/**
 * Re-exported so callers need one import rather than two, and so the error
 * classes a route does `instanceof` against provably come from the same module
 * as the ones the active binding throws — see `lib/ports/voicemail-routing.ts`.
 */
export { EXTENSION_PATTERN } from '@vox-pop/shared/types/voicemail';
export { ExtensionTakenError, TooManyExtensionsError } from './voicemail-routing.js';

// --- connector_configs and screening_rules ---------------------------------
//
// These two already had ports (`@vox-pop/hosted/ports/*`), so the binding is an
// object rather than a set of functions. The delegating wrapper is a holdover
// from the switch: it existed so the service singletons below, which are
// constructed at import time, would not fix the choice at import time too. With
// one implementation left it is merely indirection — harmless, and cheaper to
// leave than to unpick from four service constructors.

const connectorConfigDependencies: ConnectorConfigDependencies = {
    getConfig: (...args) =>
        postgresConnectorConfigDependencies.getConfig(...args),
    saveConfig: (...args) =>
        postgresConnectorConfigDependencies.saveConfig(...args),
    updateConfig: (...args) =>
        postgresConnectorConfigDependencies.updateConfig(...args),
    deleteConfig: (...args) =>
        postgresConnectorConfigDependencies.deleteConfig(...args),
    now: () => postgresConnectorConfigDependencies.now(),
};

const screeningDependencies: ScreeningRuleDependencies = {
    listRules: (...args) =>
        postgresScreeningDependencies.listRules(...args),
    getRule: (...args) =>
        postgresScreeningDependencies.getRule(...args),
    createRule: (...args) =>
        postgresScreeningDependencies.createRule(...args),
    updateRule: (...args) =>
        postgresScreeningDependencies.updateRule(...args),
    deleteRule: (...args) =>
        postgresScreeningDependencies.deleteRule(...args),
    now: () => postgresScreeningDependencies.now(),
    newId: () => postgresScreeningDependencies.newId(),
};

/**
 * The storage-agnostic services from `@vox-pop/hosted`, bound to whichever
 * implementation `DATABASE_URL` selects.
 *
 * These replaced `adapters/outbound/firebase/{connector-config,screening}-service.ts`,
 * which are **deleted**. The per-family wiring convention from A3 was "each
 * migrated route family gets its own small `*-service.ts`" so that landing a
 * family did not churn a shared aggregate; with two candidate bindings per
 * family the wiring has to live where the choice is made, and a per-family file
 * that binds neither implementation would be a redirect with nothing in it.
 */
export const connectorConfigService = new ConnectorConfigService(connectorConfigDependencies);
export const screeningService = new ScreeningService(screeningDependencies);

// ===========================================================================
// Wave 2 — enrichment and CRM
// ===========================================================================
//
// `specs/future/cloudflare-migration.md` § 6, Wave 2. Four adapters, three
// tables (`migrations/0002_wave2_enrichment_crm.sql`): reply app-enrichment,
// per-viewer people enrichment, the People projection, and the call-forwarding
// reverse index — which turns out to own no table at all.
//
// Everything above about *how* the choice is made applies unchanged: one
// switch, read per call, from `DATABASE_URL`. Wave 2 adds no new configuration
// and no second flag — one variable, one meaning.
//
// ## call-forwarding shares Wave 1's storage
//
// § 6 flagged it as "(shares `items`; confirm ownership during the port)".
// Confirmed: it owns nothing. It is a pure reader of `connector_configs`, the
// store Wave 1 ported, via two reverse lookups that were collection-group
// queries in Firestore and are two indexed SELECTs here. So it has nothing to
// backfill — and it could not have been ported before Wave 1, which is the one
// place § 6's dependency ordering was understated.

/**
 * Reply app-enrichment — notes, triage, read-state, and the AI blob.
 *
 * Note which AI: sentiment, energy, summaries and tags, all derived *from* a
 * transcript that Antiphony's transcribe stage produces. Nothing on either side
 * of this switch transcribes. See the boundary table in CLAUDE.md.
 */
const replyAppEnrichmentDependencies: ReplyAppEnrichmentDependencies = {
    getEnrichment: (...args) =>
        postgresReplyAppEnrichmentDependencies.getEnrichment(...args),
    getEnrichments: (...args) =>
        postgresReplyAppEnrichmentDependencies.getEnrichments(...args),
    setEnrichment: (...args) =>
        postgresReplyAppEnrichmentDependencies.setEnrichment(...args),
    listByAiStatus: (...args) =>
        postgresReplyAppEnrichmentDependencies.listByAiStatus(...args),
    countPipeline: (...args) =>
        postgresReplyAppEnrichmentDependencies.countPipeline(...args),
};

export type { PromptEnrichmentRollup };

/**
 * The prompt `analytics` rollup (F4) — per-prompt aggregates of the reply
 * scores above, grouped by thread root. Migration 0011 has the reasoning.
 */
export const setReplyRootPostId = (postId: string, rootPostId: string): Promise<void> =>
    postgresSetReplyRootPostId(postId, rootPostId);

export const getPromptEnrichmentRollups = (
    rootPostIds: string[],
): Promise<Map<string, PromptEnrichmentRollup>> => postgresGetPromptEnrichmentRollups(rootPostIds);

/** Per-viewer CRM about a person: label, notes, tags, and the alias set. */
const personEnrichmentsDependencies: PersonEnrichmentsDependencies = {
    getEnrichment: (...args) =>
        postgresPersonEnrichmentsDependencies.getEnrichment(...args),
    setEnrichment: (...args) =>
        postgresPersonEnrichmentsDependencies.setEnrichment(...args),
    appendAlias: (...args) =>
        postgresPersonEnrichmentsDependencies.appendAlias(...args),
    listViewerEnrichments: (...args) =>
        postgresPersonEnrichmentsDependencies.listViewerEnrichments(...args),
};

/** The SIP reverse-index. Reads `connector_configs`; writes nothing. */
const callForwardingDependencies: CallForwardingDependencies = {
    findUidByPhoneNumber: (...args) =>
        postgresCallForwardingDependencies.findUidByPhoneNumber(...args),
    findUidByDedicatedNumber: (...args) =>
        postgresCallForwardingDependencies.findUidByDedicatedNumber(...args),
};

/**
 * The Wave 2 services, bound to whichever implementation `DATABASE_URL` selects.
 *
 * These replaced `adapters/outbound/firebase/{reply-app-enrichment,
 * person-enrichments,call-forwarding}-service.ts`, which are **deleted** — the
 * same move Wave 1 made for connector-config and screening, and for the same
 * reason. The A3 convention was one small `*-service.ts` per route family so
 * that landing a family did not churn a shared aggregate; once a family has two
 * candidate bindings, the wiring has to live where the choice is made, and a
 * per-family file binding neither implementation is a redirect with nothing in
 * it. Three of the six shims § 6 mentions are now gone.
 */
export const replyAppEnrichmentService = new ReplyAppEnrichmentService(replyAppEnrichmentDependencies);
export const personEnrichmentsService = new PersonEnrichmentsService(personEnrichmentsDependencies);
export const callForwardingService = new CallForwardingService(callForwardingDependencies);

// --- people (the audience projection) --------------------------------------
//
// Functions rather than a service object, matching the Firebase binding it
// replaces — there is no `@vox-pop/hosted` service over this one, because the
// projection is a Vox Pop read model rather than a storage-agnostic domain
// concern.

export const recordPersonReply = (input: {
    ownerUid: string;
    personUid: string;
    at: Date;
}): Promise<void> => postgresPeople.recordPersonReply(input);

export const listPeople = (ownerUid: string, limit?: number): Promise<PersonRollup[]> =>
    postgresPeople.listPeople(ownerUid, limit);

// ===========================================================================
// Wave 3 — auth state
// ===========================================================================
//
// `specs/future/cloudflare-migration.md` § 6, Wave 3. Two adapters, four tables
// (`migrations/0003_wave3_auth_state.sql`): refresh-token rotation, and the
// three AT Proto OAuth stores.
//
// Same switch as Waves 1 and 2 — one `DATABASE_URL`, read per call.
//
// ## Why the switch is here and not in `lib/identity/adapters.ts`
//
// That file is also a stated-bindings seam, and it owns `refreshTokenStore`.
// The distinction: it maps *port roles to implementations* ("what plays the
// Store role"), while this file makes the *storage* choice. Putting a second
// `DATABASE_URL` read over there would give the migration two switches that
// could disagree, which is the argument this file already makes against a
// separate `USE_POSTGRES` flag. So `identity/adapters.ts` now binds its Store
// role to the functions below, and stays a statement about roles.
//
// ## Wave 3 is credentials, and rollback is not free here
//
// § 12 notes that the point of no return is the first write Postgres accepts
// that Firestore never saw, and says a wave carrying auth state should make
// that explicit rather than inherit Wave 1's assumption. Explicitly, then:
// unbinding `DATABASE_URL` after this ships invalidates every session opened
// since, because the refresh families live only in Postgres. The blast radius
// is "everyone logs in again", which is why this is acceptable — and it is also
// why Wave 3 deliberately has **no backfill** for refresh tokens, OAuth states
// or handoff codes. Copying live credentials between two stores buys a rollback
// nobody needs at the cost of credentials existing in two places.

export const createRefreshToken = (
    ...args: Parameters<typeof postgresRefreshTokens.createRefreshToken>
): ReturnType<typeof postgresRefreshTokens.createRefreshToken> =>
    postgresRefreshTokens.createRefreshToken(...args);

export const rotateRefreshToken = (
    token: string,
): ReturnType<typeof postgresRefreshTokens.rotateRefreshToken> =>
    postgresRefreshTokens.rotateRefreshToken(token);

export const revokeRefreshFamily = (familyId: string): Promise<void> =>
    postgresRefreshTokens.revokeRefreshFamily(familyId);

export const revokeRefreshTokenFamily = (token: string): Promise<void> =>
    postgresRefreshTokens.revokeRefreshTokenFamily(token);

/**
 * Pure prefix check — no I/O, and identical in both bindings.
 *
 * Was routed through `pick()` anyway, so that it would not be the single line
 * in the file needing attention when the other half was deleted. That deletion
 * has now happened, and this line needed none.
 */
export const isRefreshToken = (token: string): boolean =>
    postgresRefreshTokens.isRefreshToken(token);

// --- the three atproto OAuth stores ----------------------------------------

export const readOAuthState = (
    key: string,
): ReturnType<typeof postgresAtproto.readOAuthState> =>
    postgresAtproto.readOAuthState(key);

export const writeOAuthState = (key: string, state: unknown): Promise<void> =>
    postgresAtproto.writeOAuthState(key, state);

export const deleteOAuthState = (key: string): Promise<void> =>
    postgresAtproto.deleteOAuthState(key);

export const readOAuthSession = (key: string): Promise<string | null> =>
    postgresAtproto.readOAuthSession(key);

export const writeOAuthSession = (key: string, ciphertext: string): Promise<void> =>
    postgresAtproto.writeOAuthSession(key, ciphertext);

export const deleteOAuthSession = (key: string): Promise<void> =>
    postgresAtproto.deleteOAuthSession(key);

export const writeHandoffCode = (
    ...args: Parameters<typeof postgresAtproto.writeHandoffCode>
): Promise<void> => postgresAtproto.writeHandoffCode(...args);

export const consumeHandoffCode = (
    code: string,
    verifier: string,
): ReturnType<typeof postgresAtproto.consumeHandoffCode> =>
    postgresAtproto.consumeHandoffCode(code, verifier);

export const writeResponderHandoff = (
    ...args: Parameters<typeof postgresAtproto.writeResponderHandoff>
): Promise<void> => postgresAtproto.writeResponderHandoff(...args);

export const consumeResponderHandoff = (
    code: string,
    verifier: string,
): ReturnType<typeof postgresAtproto.consumeResponderHandoff> =>
    postgresAtproto.consumeResponderHandoff(code, verifier);

export type { OAuthStateLookup } from '../../adapters/outbound/postgres/atproto-oauth-store.js';
export type { HandoffEntry } from '../../adapters/outbound/postgres/atproto-oauth-store.js';
export type {
    IssuedRefreshToken,
    RotateResult,
} from '../../adapters/outbound/postgres/refresh-tokens.js';

// ===========================================================================
// Wave 4 — identity and organizations
// ===========================================================================
//
// `specs/future/cloudflare-migration.md` § 6, Wave 4. Four adapters plus a dev
// shim, five tables (`migrations/0004_wave4_identity_orgs.sql` — `users` gains
// its profile columns, and `handles` / `organizations` / `organization_members`
// / `organization_invites` arrive) and the foreign keys every earlier migration
// deferred (`0005_wave4_foreign_keys.sql`).
//
// Same switch as Waves 1–3 — one `DATABASE_URL`, read per call.
//
// ## This wave owns the row every other wave points at
//
// Which changes what a rollback costs. Waves 1 and 2 could be unbound and
// rebound freely; Wave 3 noted that unbinding invalidates sessions opened since,
// with a blast radius of "everyone logs in again". Here the blast radius is
// every *account* created since: a user who signs up on Postgres has no
// Firestore document, so unbinding makes them a stranger — and their prompts,
// replies and People rows, which live in Postgres tables keyed on a uid nothing
// else knows, hydrate to nothing. § 12's "first write Postgres accepts that
// Firestore never saw" is not a metaphor at this wave; it is a person.
//
// ## Why the identity adapters were not on the switch before
//
// Waves 1–3 could be routed through this file mechanically because their
// consumers already imported them here. These four were imported *directly* by
// eighteen route handlers, three `lib/` composers and one middleware — the same
// shape as `reply-notifications.ts`, which is how Wave 1 shipped a split-brain.
// All of them now come through this file, and `dev-fixtures` is on the switch
// for exactly that reason rather than because a dev shortcut deserves a seam.
//
// ## Firebase Auth's five calls end here
//
// `user-auth.ts` is on the switch like everything else, but two of its functions
// have no Postgres counterpart because they have no purpose: `setActiveOrgClaims`
// and `syncOrgClaims` wrote custom claims nothing in the tree reads. See that
// module's header for the evidence, and `POST /users/switch-org` for what
// happened to its one caller.

// --- users: the profile read surface -----------------------------------------

export const loadUserProfile = (uid: string): Promise<ProfileView | null> =>
    postgresProfileRead.loadUserProfile(uid);

export const loadUserProfiles = (uids: string[]): Promise<Map<string, ProfileView>> =>
    postgresProfileRead.loadUserProfiles(uids);

export const getUserProfileByHandle = (handle: string): Promise<ProfileView | null> =>
    postgresProfileRead.getUserProfileByHandle(handle);

export const getLinkedDid = (uid: string): Promise<string | null> =>
    postgresProfileRead.getLinkedDid(uid);

export const listAllHandles = (): Promise<string[]> =>
    postgresProfileRead.listAllHandles();

// --- users + handles: the identity write surface ------------------------------

export const findUserByDid = (did: string): Promise<string | null> =>
    postgresIdentityWrite.findUserByDid(did);

export const ensureUserStub = (uid: string): Promise<boolean> =>
    postgresIdentityWrite.ensureUserStub(uid);

export const ensureUserForPhone = (
    phoneNumber: string,
): Promise<{ uid: string; created: boolean }> =>
    postgresIdentityWrite.ensureUserForPhone(phoneNumber);

export const linkPhoneToUser = (uid: string, phoneNumber: string): Promise<void> =>
    postgresIdentityWrite.linkPhoneToUser(uid, phoneNumber);

export const purgeOrphanedUser = (uid: string): Promise<void> =>
    postgresIdentityWrite.purgeOrphanedUser(uid);

export const resolveHandleOwner = (handle: string): Promise<string | null> =>
    postgresIdentityWrite.resolveHandleOwner(handle);

export const claimHandle = (uid: string, handle: string): Promise<void> =>
    postgresIdentityWrite.claimHandle(uid, handle);

export const deactivateUser = (uid: string): Promise<void> =>
    postgresIdentityWrite.deactivateUser(uid);

export const setUserDisabled = (uid: string, disabled: boolean): Promise<boolean> =>
    postgresIdentityWrite.setUserDisabled(uid, disabled);

export const setUserTier = (
    ...args: Parameters<typeof postgresIdentityWrite.setUserTier>
): Promise<void> => postgresIdentityWrite.setUserTier(...args);

export const removeBlueskyIdentity = (uid: string): Promise<void> =>
    postgresIdentityWrite.removeBlueskyIdentity(uid);

export const setBlueskyIdentity = (
    uid: string,
    identity: { handle: string; did: string },
): Promise<void> =>
    postgresIdentityWrite.setBlueskyIdentity(uid, identity);

export const updateUserProfile = (
    uid: string,
    updates: Parameters<typeof postgresIdentityWrite.updateUserProfile>[1],
): Promise<void> =>
    postgresIdentityWrite.updateUserProfile(uid, updates);

export type { ProfileWriteDto } from '../../adapters/outbound/postgres/user-identity-write.js';

// --- the user directory (what Firebase Auth was) ------------------------------

export const createAuthUser = (): Promise<string> =>
    postgresUserAuth.createAuthUser();

export const ensureAuthUser = (
    uid: string,
    profile?: { phoneNumber?: string; displayName?: string },
): Promise<boolean> => postgresUserAuth.ensureAuthUser(uid, profile);

export const findOrCreateAuthUserByPhone = (
    phoneNumber: string,
): Promise<{ uid: string; created: boolean }> =>
    postgresUserAuth.findOrCreateAuthUserByPhone(phoneNumber);

export const bindPhoneToAuthUser = (
    uid: string,
    phoneNumber: string,
): ReturnType<typeof postgresUserAuth.bindPhoneToAuthUser> =>
    postgresUserAuth.bindPhoneToAuthUser(uid, phoneNumber);

export const unbindPhoneFromAuthUser = (
    uid: string,
): ReturnType<typeof postgresUserAuth.unbindPhoneFromAuthUser> =>
    postgresUserAuth.unbindPhoneFromAuthUser(uid);

export const authUserHasBlueskyIdentity = (uid: string): Promise<boolean> =>
    postgresUserAuth.authUserHasBlueskyIdentity(uid);

export const revokeUserSessions = (uid: string): Promise<void> =>
    postgresUserAuth.revokeUserSessions(uid);

export const isUserDisabled = (uid: string): Promise<boolean> =>
    postgresUserAuth.isUserDisabled(uid);

export const getAccountBlock = (uid: string): Promise<'disabled' | 'deactivated' | null> =>
    postgresUserAuth.getAccountBlock(uid);

export const deleteAuthUser = (uid: string): Promise<void> =>
    postgresUserAuth.deleteAuthUser(uid);

// --- the emulator-only dev fixture --------------------------------------------
//
// On the switch for the reason the Wave 4 header gives: it writes `users` and
// `handles` directly, so leaving it off would reproduce Wave 1's split-brain in
// the one place `npm run dev:stack` exercises on every boot. The route that
// calls it is emulator-gated; the binding is not, because "which store" and
// "which environment" are different questions.

export const ensureDevUser = (fixture: DevUserFixture): Promise<{ created: boolean }> =>
    postgresDevFixtures.ensureDevUser(fixture);

export type { DevUserFixture } from '../../adapters/outbound/postgres/dev-fixtures.js';

// --- organizations -------------------------------------------------------------
//
// This replaced `adapters/outbound/firebase/organization-service.ts`, which was
// **deleted** — the same move Waves 1 and 2 made for their five service shims,
// for the same reason: once a family has two candidate bindings, the wiring has
// to live where the choice is made, and a per-family file that binds neither
// implementation is a redirect with nothing in it. That was the last of the six
// shims § 6 counted.

const organizationDependencies: OrganizationDependencies = {
    newOrganizationId: () =>
        postgresOrganizationDependencies.newOrganizationId(),
    saveOrganization: (...args) =>
        postgresOrganizationDependencies.saveOrganization(...args),
    createOrganizationWithOwner: (...args) =>
        postgresOrganizationDependencies.createOrganizationWithOwner(...args),
    getOrganizationById: (...args) =>
        postgresOrganizationDependencies.getOrganizationById(...args),
    getOrganizationBySlug: (...args) =>
        postgresOrganizationDependencies.getOrganizationBySlug(...args),
    getOrganizationsForMember: (...args) =>
        postgresOrganizationDependencies.getOrganizationsForMember(...args),
    updateOrganization: (...args) =>
        postgresOrganizationDependencies.updateOrganization(...args),
    getMemberRole: (...args) =>
        postgresOrganizationDependencies.getMemberRole(...args),
    listMembers: (...args) =>
        postgresOrganizationDependencies.listMembers(...args),
    saveMember: (...args) =>
        postgresOrganizationDependencies.saveMember(...args),
    updateMemberRole: (...args) =>
        postgresOrganizationDependencies.updateMemberRole(...args),
    deleteMember: (...args) =>
        postgresOrganizationDependencies.deleteMember(...args),
    newInviteId: (...args) =>
        postgresOrganizationDependencies.newInviteId(...args),
    saveInvite: (...args) =>
        postgresOrganizationDependencies.saveInvite(...args),
    getInviteById: (...args) =>
        postgresOrganizationDependencies.getInviteById(...args),
    updateInviteStatus: (...args) =>
        postgresOrganizationDependencies.updateInviteStatus(...args),
    countOrgMembers: (...args) =>
        postgresOrganizationDependencies.countOrgMembers(...args),
    loadUser: (...args) =>
        postgresOrganizationDependencies.loadUser(...args),
    getOrgName: (...args) =>
        postgresOrganizationDependencies.getOrgName(...args),
    now: () => postgresOrganizationDependencies.now(),
};

export const organizationService = new OrganizationService(organizationDependencies);

// ---------------------------------------------------------------------------
// Admin console — the audit log (`specs/admin-dashboard.md` § 7)
// ---------------------------------------------------------------------------
//
// Postgres only, with no candidate second binding: it was specified after the
// Firebase exit, so there was never a Firestore half to choose between.

export const beginAdminAudit = (entry: AdminAuditStart): Promise<string> =>
    postgresAdminAudit.beginAdminAudit(entry);

export const completeAdminAudit = (id: string, result: Record<string, unknown>): Promise<void> =>
    postgresAdminAudit.completeAdminAudit(id, result);

export const listAdminAudit = (opts: {
    cursor?: string | null;
    limit: number;
}): Promise<{ items: AdminAuditEntry[]; nextCursor: string | null }> =>
    postgresAdminAudit.listAdminAudit(opts);

export type { AdminAuditStart };

// ---------------------------------------------------------------------------
// Admin console — user lookups (`specs/admin-dashboard.md` § 6.2)
// ---------------------------------------------------------------------------
//
// Read-only, and unlike `loadUserProfile` these include deactivated accounts —
// see the adapter's header for why a support lookup must.

export const searchAdminUsers = (q: string, limit: number): Promise<AdminUserRow[]> =>
    postgresAdminUsers.searchAdminUsers(q, limit);

export const getAdminUser = (uid: string): Promise<AdminUserRow | null> =>
    postgresAdminUsers.getAdminUser(uid);

export const listAdminUserOrgs = (uid: string): Promise<AdminOrgMembershipRow[]> =>
    postgresAdminUsers.listAdminUserOrgs(uid);

export { classifyUserQuery } from '../../adapters/outbound/postgres/admin-user-directory.js';
export type { AdminUserRow, AdminOrgMembershipRow };

// ===========================================================================
// Personal API keys (`migrations/0012_api_keys.sql`)
// ===========================================================================
//
// Exchanged at `POST /api/v1/auth/token` for an `api`-audience session JWT; see
// `adapters/outbound/postgres/api-keys.ts` for why a key never authenticates a
// request by itself.

export const createApiKey = (
    ...args: Parameters<typeof postgresApiKeys.createApiKey>
): ReturnType<typeof postgresApiKeys.createApiKey> => postgresApiKeys.createApiKey(...args);

export const listApiKeys = (uid: string): ReturnType<typeof postgresApiKeys.listApiKeys> =>
    postgresApiKeys.listApiKeys(uid);

export const revokeApiKey = (uid: string, id: string): Promise<boolean> => postgresApiKeys.revokeApiKey(uid, id);

export const redeemApiKey = (key: string): ReturnType<typeof postgresApiKeys.redeemApiKey> =>
    postgresApiKeys.redeemApiKey(key);

export type { ApiKeySummary } from '../../adapters/outbound/postgres/api-keys.js';

// ---------------------------------------------------------------------------
// Erasure (`specs/drafts/partner-readiness.md` § 2.4)
//
// The Vox Pop rows behind a post Antiphony deleted, and the rows keyed to an
// erased user. Used by `lib/reply-deletion.ts` and `lib/account-erasure.ts`;
// every function is a set of idempotent deletes (see `erasure-store.ts`).
// ---------------------------------------------------------------------------

export type { UserRowCounts };

export const deletePostAppState = (postIds: readonly string[]): Promise<void> =>
    postgresErasure.deletePostAppState(postIds);

export const detachKeptReplies = (replyIds: readonly string[]): Promise<void> =>
    postgresErasure.detachKeptReplies(replyIds);

export const forgetReplyCounters = (input: { rootPostId: string; ownerUid?: string; replierUid: string }): Promise<void> =>
    postgresErasure.forgetReplyCounters(input);

export const deleteUserRows = (uid: string, did: string | null): Promise<UserRowCounts> =>
    postgresErasure.deleteUserRows(uid, did);

export const readErasureSubject = (uid: string): Promise<{ did: string | null } | null> =>
    postgresErasure.readErasureSubject(uid);
