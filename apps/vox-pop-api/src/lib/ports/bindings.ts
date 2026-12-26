// Wave 1 — leaf adapters and storage-agnostic services.
import * as postgresPushTokens from '../../adapters/outbound/postgres/push-token-store.js';
import * as postgresPushReceipts from '../../adapters/outbound/postgres/push-receipt-store.js';
import * as postgresBadges from '../../adapters/outbound/postgres/user-badge-counters.js';
import * as postgresSip from '../../adapters/outbound/postgres/user-sip-enrichment.js';
import * as postgresPromptState from '../../adapters/outbound/postgres/prompt-app-state.js';
import * as postgresContentReports from '../../adapters/outbound/postgres/content-reports.js';
import * as postgresVoicemail from '../../adapters/outbound/postgres/voicemail-routing.js';
import { postgresConnectorConfigDependencies } from '../../adapters/outbound/postgres/connector-config-dependencies.js';
import { postgresScreeningDependencies } from '../../adapters/outbound/postgres/screening-dependencies.js';
import { ConnectorConfigService } from '@vox-pop/hosted/services/connector-config';
import { ScreeningService } from '@vox-pop/hosted/services/screening';
import type { ConnectorConfigDependencies } from '@vox-pop/hosted/ports/connector-config-dependencies';
import type { ScreeningRuleDependencies } from '@vox-pop/hosted/ports/screening-dependencies';
import type { PromptAppState, PromptStatus, ReachKind } from './prompt-app-state.js';
import type { VoicemailRouting } from './voicemail-routing.js';
import type { PushDevice, PushDeviceKind } from 'shared/api-codecs';

// Wave 2 — enrichment and CRM.
import {
    postgresReplyAppEnrichmentDependencies,
    getPromptEnrichmentRollups as postgresGetPromptEnrichmentRollups,
    setReplyRootPostId as postgresSetReplyRootPostId,
    readReplyEnrichmentCreatedAt as postgresReadReplyEnrichmentCreatedAt,
    type PromptEnrichmentRollup,
} from '../../adapters/outbound/postgres/reply-app-enrichment.js';
import { postgresPersonEnrichmentsDependencies } from '../../adapters/outbound/postgres/person-enrichments-dependencies.js';
import { postgresCallForwardingDependencies } from '../../adapters/outbound/postgres/call-forwarding-dependencies.js';
import * as postgresPeople from '../../adapters/outbound/postgres/people-projection.js';
import * as postgresOrgContent from '../../adapters/outbound/postgres/org-content.js';
import { ReplyAppEnrichmentService } from '@vox-pop/hosted/services/reply-app-enrichment';
import { PersonEnrichmentsService } from '@vox-pop/hosted/services/person-enrichments';
import { CallForwardingService } from '@vox-pop/hosted/services/call-forwarding';
import type { ReplyAppEnrichmentDependencies } from '@vox-pop/hosted/ports/reply-app-enrichment-dependencies';
import type { PersonEnrichmentsDependencies } from '@vox-pop/hosted/ports/person-enrichments-dependencies';
import type { CallForwardingDependencies } from '@vox-pop/hosted/ports/call-forwarding-dependencies';
import type { PersonRollup } from './people-projection.js';

/**
 * The bindings in use — one per port in this directory.
 *
 * Thin on purpose: the choice of implementation is *stated* here rather than
 * implied by whichever module happened to import which. Storage/blob bindings
 * live in `bindings-storage.ts`, auth/API-key bindings in `bindings-auth.ts`,
 * and identity/org/admin/erasure bindings in `bindings-identity.ts`; all are
 * re-exported from this barrel so callers have one import path.
 */
export * from './bindings-storage.js';
export * from './bindings-auth.js';
export * from './bindings-identity.js';
export * from './bindings-private-prompts.js';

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

export const setPromptUnlisted = (postId: string, unlisted: boolean): Promise<void> =>
    postgresPromptState.setPromptUnlisted(postId, unlisted);

export const setPromptBlueskyPost = (
    ...args: Parameters<typeof postgresPromptState.setPromptBlueskyPost>
): Promise<void> => postgresPromptState.setPromptBlueskyPost(...args);

export const setPromptBlueskyShowReplies = (
    postId: string,
    showReplies: boolean,
): Promise<void> => postgresPromptState.setPromptBlueskyShowReplies(postId, showReplies);

export const clearPromptBlueskyPost = (postId: string): Promise<void> =>
    postgresPromptState.clearPromptBlueskyPost(postId);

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

// Content reports (docs/moderation.md).
export const createContentReport = (
    ...args: Parameters<typeof postgresContentReports.createContentReport>
): ReturnType<typeof postgresContentReports.createContentReport> =>
    postgresContentReports.createContentReport(...args);

export const listOpenReportGroups = (
    limit: number,
): ReturnType<typeof postgresContentReports.listOpenReportGroups> =>
    postgresContentReports.listOpenReportGroups(limit);

export const resolveContentReports = (
    ...args: Parameters<typeof postgresContentReports.resolveContentReports>
): Promise<number> => postgresContentReports.resolveContentReports(...args);

export const countOpenReports = (): Promise<number> => postgresContentReports.countOpenReports();

export const openReportsSummary = (): ReturnType<typeof postgresContentReports.openReportsSummary> =>
    postgresContentReports.openReportsSummary();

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
/** When Vox Pop first recorded a reply; see the adapter for why it is separate. */
export const readReplyEnrichmentCreatedAt = (postId: string): Promise<Date | null> =>
    postgresReadReplyEnrichmentCreatedAt(postId);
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

// --- organizations' own content (`specs/organizations.md` § 4, migrations 0023 and 0024) ---
//
// The org → prompt index and its reverse pointer, the org's audience rollup,
// and its shared notes and tags. Functions, like the people projection above.

export type {
    OrgPromptOwnership,
    OrgPromptPage,
    OrgPersonRollup,
    OrgPersonNotes,
    OrgSettings,
    OrgRemoteReply,
    OrgGroupQueuedWrite,
} from '../../adapters/outbound/postgres/org-content.js';
export const recordOrgPrompt = postgresOrgContent.recordOrgPrompt;
export const setOrgPromptReplySpaceUri = postgresOrgContent.setOrgPromptReplySpaceUri;
export const getOrgPromptOwnership = postgresOrgContent.getOrgPromptOwnership;
export const getOrgPromptOwnerships = postgresOrgContent.getOrgPromptOwnerships;
export const listOrgPrompts = postgresOrgContent.listOrgPrompts;
export const deleteOrgPrompts = postgresOrgContent.deleteOrgPrompts;
export const recordOrgPersonReply = postgresOrgContent.recordOrgPersonReply;
export const listOrgPeople = postgresOrgContent.listOrgPeople;
export const getOrgPersonNotes = postgresOrgContent.getOrgPersonNotes;
export const setOrgPersonNotes = postgresOrgContent.setOrgPersonNotes;
export const setOrgPromptFollow = postgresOrgContent.setOrgPromptFollow;
export const getFollowedOrgPromptIds = postgresOrgContent.getFollowedOrgPromptIds;
export const listOrgPromptFollowers = postgresOrgContent.listOrgPromptFollowers;
export const getOrgSettings = postgresOrgContent.getOrgSettings;
export const setOrgSettings = postgresOrgContent.setOrgSettings;
export const recordOrgRemoteReply = postgresOrgContent.recordOrgRemoteReply;
export const getOrgRemoteReply = postgresOrgContent.getOrgRemoteReply;
export const getOrgRemoteRepliesByUris = postgresOrgContent.getOrgRemoteRepliesByUris;
export const listOrgRemoteRepliesByAuthor = postgresOrgContent.listOrgRemoteRepliesByAuthor;
export const listOrgRemoteReplies = postgresOrgContent.listOrgRemoteReplies;
export const deleteOrgRemoteReply = postgresOrgContent.deleteOrgRemoteReply;
export const enqueueOrgGroupWrite = postgresOrgContent.enqueueOrgGroupWrite;
export const listOrgGroupWrites = postgresOrgContent.listOrgGroupWrites;
export const markOrgGroupWriteAttempt = postgresOrgContent.markOrgGroupWriteAttempt;
export const getOrgGroupWrite = postgresOrgContent.getOrgGroupWrite;
export const listQueuedOrgRepliesByAuthor = postgresOrgContent.listQueuedOrgRepliesByAuthor;
export const listOrgIdsWithGroupWrites = postgresOrgContent.listOrgIdsWithGroupWrites;
export const claimOrgGroupWrite = postgresOrgContent.claimOrgGroupWrite;
export const finishOrgGroupWrite = postgresOrgContent.finishOrgGroupWrite;
export const countOrgGroupWrites = postgresOrgContent.countOrgGroupWrites;
export const countOrgGroupWritesByKind = postgresOrgContent.countOrgGroupWritesByKind;
export const listQueuedOrgRepliesByPrompt = postgresOrgContent.listQueuedOrgRepliesByPrompt;

// --- Atmosphere Groups OAuth & org <-> group link (phase 6 M1, migration 0027) ---
export {
    createGroupOAuthStore,
    deleteExpiredGroupOAuthEntries,
    deleteOrgGroup,
    getOrgGroup,
    getOrgGroupByDid,
    getOrgGroupByHandle,
    updateOrgGroupSessionStatus,
    upsertOrgGroup,
    type UpsertOrgGroupInput,
} from '../../adapters/outbound/postgres/organization-groups.js';

// --- AT Protocol follow-graph & profile cache (migration 0032) ---
export {
    listStaleGraphEntries,
    readAtprotoGraphCache,
    upsertAtprotoProfiles,
    upsertAtprotoRelationships,
    type GraphCacheReadResult,
    type StaleGraphEntries,
} from '../../adapters/outbound/postgres/atproto-graph-cache.js';
