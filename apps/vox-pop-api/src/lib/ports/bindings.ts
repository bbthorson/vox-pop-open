import {
    firebasePendingUploadStore,
    firebaseStagedAudioStore,
} from '../../adapters/outbound/firebase/pending-upload-store.js';
import { postgresPendingUploadStore } from '../../adapters/outbound/postgres/pending-upload-store.js';
import { firebaseIdempotencyStore } from '../../adapters/outbound/firebase/idempotency-store.js';
import { postgresIdempotencyStore } from '../../adapters/outbound/postgres/idempotency-store.js';
import { firebaseRateLimitStore } from '../../adapters/outbound/firebase/rate-limit-store.js';
import { postgresRateLimitStore } from '../../adapters/outbound/postgres/rate-limit-store.js';
import type { PendingUploadStore, StagedAudioStore } from './pending-uploads.js';
import type { IdempotencyStore } from './idempotency.js';
import type { RateLimitStore } from './rate-limit.js';

// Wave 1 — both candidate implementations of each leaf adapter, plus the two
// storage-agnostic services they feed. See the Wave 1 section below.
import { isNeonConfigured } from '../neon.js';
import { logger } from '../logger.js';
import * as firebaseFcmTokens from '../../adapters/outbound/firebase/fcm-token-store.js';
import * as postgresFcmTokens from '../../adapters/outbound/postgres/fcm-token-store.js';
import * as firebaseBadges from '../../adapters/outbound/firebase/user-badge-counters.js';
import * as postgresBadges from '../../adapters/outbound/postgres/user-badge-counters.js';
import * as firebaseSip from '../../adapters/outbound/firebase/user-sip-enrichment.js';
import * as postgresSip from '../../adapters/outbound/postgres/user-sip-enrichment.js';
import * as firebasePromptState from '../../adapters/outbound/firebase/prompt-app-state.js';
import * as postgresPromptState from '../../adapters/outbound/postgres/prompt-app-state.js';
import * as firebaseVoicemail from '../../adapters/outbound/firebase/voicemail-routing.js';
import * as postgresVoicemail from '../../adapters/outbound/postgres/voicemail-routing.js';
import { firebaseConnectorConfigDependencies } from '../../adapters/outbound/firebase/connector-config-dependencies.js';
import { postgresConnectorConfigDependencies } from '../../adapters/outbound/postgres/connector-config-dependencies.js';
import { firebaseScreeningDependencies } from '../../adapters/outbound/firebase/screening-dependencies.js';
import { postgresScreeningDependencies } from '../../adapters/outbound/postgres/screening-dependencies.js';
import { ConnectorConfigService } from '@vox-pop/hosted/services/connector-config';
import { ScreeningService } from '@vox-pop/hosted/services/screening';
import type { ConnectorConfigDependencies } from '@vox-pop/hosted/ports/connector-config-dependencies';
import type { ScreeningRuleDependencies } from '@vox-pop/hosted/ports/screening-dependencies';
import type { PromptAppState, PromptStatus } from './prompt-app-state.js';
import type { VoicemailRouting } from './voicemail-routing.js';

// Wave 2 — enrichment and CRM. See the Wave 2 section below.
import { firebaseReplyAppEnrichmentDependencies } from '../../adapters/outbound/firebase/reply-app-enrichment-firebase.js';
import { postgresReplyAppEnrichmentDependencies } from '../../adapters/outbound/postgres/reply-app-enrichment.js';
import { firebasePersonEnrichmentsDependencies } from '../../adapters/outbound/firebase/person-enrichments-dependencies.js';
import { postgresPersonEnrichmentsDependencies } from '../../adapters/outbound/postgres/person-enrichments-dependencies.js';
import { firebaseCallForwardingDependencies } from '../../adapters/outbound/firebase/call-forwarding-dependencies.js';
import { postgresCallForwardingDependencies } from '../../adapters/outbound/postgres/call-forwarding-dependencies.js';
import * as firebasePeople from '../../adapters/outbound/firebase/people-projection.js';
import * as postgresPeople from '../../adapters/outbound/postgres/people-projection.js';
import { ReplyAppEnrichmentService } from '@vox-pop/hosted/services/reply-app-enrichment';
import { PersonEnrichmentsService } from '@vox-pop/hosted/services/person-enrichments';
import { CallForwardingService } from '@vox-pop/hosted/services/call-forwarding';
import type { ReplyAppEnrichmentDependencies } from '@vox-pop/hosted/ports/reply-app-enrichment-dependencies';
import type { PersonEnrichmentsDependencies } from '@vox-pop/hosted/ports/person-enrichments-dependencies';
import type { CallForwardingDependencies } from '@vox-pop/hosted/ports/call-forwarding-dependencies';
import type { PersonRollup } from './people-projection.js';

// Wave 3 — auth state. See the Wave 3 section below.
import * as firebaseRefreshTokens from '../../adapters/outbound/firebase/refresh-tokens.js';
import * as postgresRefreshTokens from '../../adapters/outbound/postgres/refresh-tokens.js';
import * as firebaseAtproto from '../../adapters/outbound/firebase/atproto-oauth-store.js';
import * as postgresAtproto from '../../adapters/outbound/postgres/atproto-oauth-store.js';

// Wave 4 — identity and organizations. See the Wave 4 section below.
import * as firebaseProfileRead from '../../adapters/outbound/firebase/user-profile-read.js';
import * as postgresProfileRead from '../../adapters/outbound/postgres/user-profile-read.js';
import * as firebaseIdentityWrite from '../../adapters/outbound/firebase/user-identity-write.js';
import * as postgresIdentityWrite from '../../adapters/outbound/postgres/user-identity-write.js';
import * as firebaseUserAuth from '../../adapters/outbound/firebase/user-auth.js';
import * as postgresUserAuth from '../../adapters/outbound/postgres/user-auth.js';
import * as firebaseDevFixtures from '../../adapters/outbound/firebase/dev-fixtures.js';
import * as postgresDevFixtures from '../../adapters/outbound/postgres/dev-fixtures.js';
import { firebaseOrganizationDependencies } from '../../adapters/outbound/firebase/organizations-dependencies.js';
import { postgresOrganizationDependencies } from '../../adapters/outbound/postgres/organizations-dependencies.js';
import { OrganizationService } from '@vox-pop/hosted';
import type { OrganizationDependencies } from '@vox-pop/hosted';
import type { ProfileView } from 'shared/types/views';
import type { DevUserFixture } from '../../adapters/outbound/firebase/dev-fixtures.js';

/**
 * The bindings in use — one per port in this directory.
 *
 * Same idea as `lib/identity/adapters.ts`: thin on purpose, and the point is
 * that the choice of implementation is *stated* somewhere rather than implied
 * by whichever module happened to import which. This is the file you edit to
 * change a backend.
 *
 * | Port | Binding today | Where it's headed |
 * | :-- | :-- | :-- |
 * | `PendingUploadStore` | on the switch (Phase 4) | Workers KV, if its native TTL is still wanted |
 * | `IdempotencyStore` | on the switch (Phase 4) | stays Postgres |
 * | `RateLimitStore` | on the switch (Phase 4) | **Durable Object** at Phase D — § 5 / § 11 |
 * | `StagedAudioStore` | Cloud Storage `pending/…` | R2, with the avatars (§ 8.3) |
 *
 * The first three moved in Phase 4. § 5 had named Cloudflare primitives for two
 * of them, and the reason they landed on Postgres instead is ordering rather
 * than disagreement: a Durable Object is only addressable from inside a Worker,
 * the BFF is on Cloud Run until Phase D, and the clean break that makes Phase D
 * possible needs these three off Firebase first. See `migrations/0006` and
 * `lib/ports/rate-limit.ts`. Phase D adds the DO as a third binding; nothing
 * above these lines changes when it does.
 *
 * ## Where the Postgres bindings go
 *
 * The Neon driver and its connection config landed ahead of Wave 1 and live in
 * [`lib/neon.ts`](../neon.ts) — the Postgres counterpart to `lib/firebase-admin.ts`,
 * and like it, a bootstrap rather than a binding. Postgres implementations go in
 * `adapters/outbound/postgres/`, mirroring `adapters/outbound/firebase/`, and get
 * their handle from `getSql()` (or `getPool()` where a transaction has to be
 * interactive).
 *
 * Swapping a store is then a one-line edit *in this file*: import the postgres
 * binding instead of the firebase one. That is the whole point of the seam, and
 * it is why no route handler, service, or schema changes when Phase C runs.
 */

/**
 * Rows for parked recordings. 10-minute TTL, enforced on read by the caller —
 * see the expiry contract in `lib/ports/pending-uploads.ts`.
 */
export const pendingUploadStore: PendingUploadStore = {
    put: (...args) => pick(postgresPendingUploadStore, firebasePendingUploadStore).put(...args),
    get: (...args) => pick(postgresPendingUploadStore, firebasePendingUploadStore).get(...args),
    delete: (...args) => pick(postgresPendingUploadStore, firebasePendingUploadStore).delete(...args),
};

/**
 * Cloud Storage objects for the parked bytes.
 *
 * NOT the BFF's only Storage use, as this comment claimed until 2026-08-15:
 * `adapters/inbound/rest/users-avatar.ts` writes `avatars/…` through
 * `getAdminStorage().bucket()` directly, with no port. It is the harder of the
 * two to migrate — its objects are public and their absolute URLs are persisted
 * into `users/{uid}.avatarUrl`, so moving that bucket rewrites rows rather than
 * copying keys. See `specs/future/cloudflare-migration.md` § 8.3.
 */
export const stagedAudioStore: StagedAudioStore = firebaseStagedAudioStore;

/** Idempotency-Key claims. 24-hour TTL, 15-minute processing timeout. */
export const idempotencyStore: IdempotencyStore = {
    claim: (...args) => pick(postgresIdempotencyStore, firebaseIdempotencyStore).claim(...args),
    complete: (...args) => pick(postgresIdempotencyStore, firebaseIdempotencyStore).complete(...args),
    release: (...args) => pick(postgresIdempotencyStore, firebaseIdempotencyStore).release(...args),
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
    hit: (...args) => pick(postgresRateLimitStore, firebaseRateLimitStore).hit(...args),
};

// ===========================================================================
// Wave 1 — the seven leaf adapters
// ===========================================================================
//
// `specs/future/cloudflare-migration.md` § 6, Wave 1. These seven have both a
// Firebase and a Postgres implementation, and this file is where one is
// chosen. The three stores above will join them as Phase C reaches them.
//
// ## The choice is made per call, from `DATABASE_URL`
//
// Not at import time, and not by a separate feature flag.
//
// **Why not import time.** `lib/neon.ts` reads its configuration at call time
// on purpose — a module-scope read would make every route in the BFF depend on
// `DATABASE_URL` being present at boot, and for most of Phase C the correct
// state of a deployment is *not configured yet*. Selecting the binding at
// import time would reintroduce exactly that coupling one level up, and would
// additionally make the choice invisible to any test that sets the environment
// after importing a route.
//
// **Why not a separate flag.** A `USE_POSTGRES` variable can disagree with
// `DATABASE_URL`, and every state where they disagree is a broken deployment:
// flag on and no connection string is a service that cannot read; flag off with
// one is a migration that silently did not happen. One variable, one meaning —
// if there is a database configured, that is where this data lives.
//
// ## What this means operationally
//
//  - **Local dev keeps working with no setup.** `npm run dev:stack` exports no
//    `DATABASE_URL`, so the emulator stack still runs entirely on Firebase.
//    Point `DATABASE_URL` at a Neon branch to exercise the Postgres path.
//  - **Cutover is binding the secret; rollback is unbinding it.** Both are one
//    `gcloud run services update`, with no redeploy and no code change. That is
//    a materially better rollback story than § 12 assumes, and it is available
//    only because the seam is here rather than in the callers.
//  - **The fallback is silent, deliberately, and logged once.** A missing
//    `DATABASE_URL` reads and writes Firebase consistently — the failure mode
//    is "the migration did not happen", not divergence — but nothing about a
//    working service would tell you which store it used, so `logSelectedStore()`
//    says so at startup.
//
// **These are not dual-writes.** Exactly one store is live per deployment.
// Dual-writing doubles the failure surface to buy a rollback that unbinding a
// secret already provides.

/**
 * Which store the migrated adapters read and write right now.
 *
 * One function rather than one per wave, because there is one switch:
 * `DATABASE_URL` selects every ported adapter at once. A `wave2Store()` sitting
 * beside a `wave1Store()` would imply the two could disagree, and every state
 * where they disagreed would be a broken deployment — the same argument the
 * section above makes against a separate `USE_POSTGRES` flag.
 *
 * Exported for the startup log and for tests that want to assert on the
 * selection rather than on its effects.
 */
export function selectedStore(): 'postgres' | 'firebase' {
    return isNeonConfigured() ? 'postgres' : 'firebase';
}

/** Pick between two same-shaped implementations. */
function pick<T>(postgres: T, firebase: T): T {
    return isNeonConfigured() ? postgres : firebase;
}

/**
 * Say which store is live, once, at startup.
 *
 * Called from `index.ts`. Without it the two configurations are
 * indistinguishable from the outside for as long as nothing goes wrong, which
 * is the worst property a migration switch can have.
 *
 * ## The wave list is gone, because it was wrong three times running
 *
 * This line used to enumerate which waves were on the switch — `waves: [1, 2]`,
 * then `[1, 2, 3, 4]`. Wave 3 shipped without updating it, so a Wave 3 service
 * announced "Wave 1+2". Wave 4 corrected it and added a comment saying to keep
 * it current. Phase 4a then put three more stores on the same switch and broke
 * it again within the hour.
 *
 * Three failures is enough to conclude the field was not maintainable by
 * intention. It is also the *runbook's* line — the one thing operators are told
 * to trust over the spec — so being confidently wrong there is worse than being
 * silent.
 *
 * The value it was reaching for is already published, exactly and without
 * hand-maintenance: **`GET /health` returns the deployed commit sha.** "Which
 * adapters are on the switch" is a property of a commit, and the sha names the
 * commit. Duplicating a derived answer badly, next to a source that answers it
 * precisely, is the whole mistake.
 *
 * So this reports the one thing it can know from runtime state and nothing else
 * can tell you: **which store the process is actually reading and writing.**
 * That is what "did the secret mount?" means, and it cannot go stale.
 */
export function logSelectedStore(): void {
    const store = selectedStore();
    logger.info(
        { store },
        store === 'postgres'
            ? '[bindings] every migrated adapter is reading and writing Postgres'
            : '[bindings] DATABASE_URL is unset — every migrated adapter is still on Firebase',
    );
}

// --- fcm_tokens ------------------------------------------------------------

export const registerFcmToken = (uid: string, token: string): Promise<void> =>
    pick(postgresFcmTokens, firebaseFcmTokens).registerFcmToken(uid, token);

export const disableFcmToken = (uid: string, token: string): Promise<void> =>
    pick(postgresFcmTokens, firebaseFcmTokens).disableFcmToken(uid, token);

export const isFcmTokenRegistered = (uid: string, token: string): Promise<boolean> =>
    pick(postgresFcmTokens, firebaseFcmTokens).isFcmTokenRegistered(uid, token);

/** Every device token for a multicast push. Added with `incrementUnreadReplyCount` below. */
export const listFcmTokens = (uid: string): Promise<string[]> =>
    pick(postgresFcmTokens, firebaseFcmTokens).listFcmTokens(uid);

// --- users badge counters --------------------------------------------------

export const resetBadgeCounter = (
    uid: string,
    type: Parameters<typeof postgresBadges.resetBadgeCounter>[1],
): Promise<void> => pick(postgresBadges, firebaseBadges).resetBadgeCounter(uid, type);

/**
 * Add one to the unread-reply badge, returning the new count for the APNs
 * payload.
 *
 * This and `listFcmTokens` above were added together, and for one reason:
 * `reply-notifications.ts` was reaching past this seam into Firestore for both
 * — incrementing a counter that `resetBadgeCounter` cleared in Postgres, and
 * reading tokens that `registerFcmToken` wrote to Postgres. Both failures were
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
    pick(postgresBadges, firebaseBadges).incrementUnreadReplyCount(uid);

// --- user_sip --------------------------------------------------------------

export const hasSipEnrichment = (uid: string): Promise<boolean> =>
    pick(postgresSip, firebaseSip).hasSipEnrichment(uid);

// --- prompt_app_state ------------------------------------------------------

export const getPromptAppStates = (postIds: string[]): Promise<Map<string, PromptAppState>> =>
    pick(postgresPromptState, firebasePromptState).getPromptAppStates(postIds);

export const getPromptAppState = (postId: string): Promise<PromptAppState> =>
    pick(postgresPromptState, firebasePromptState).getPromptAppState(postId);

export const setPromptStatus = (postId: string, status: PromptStatus): Promise<void> =>
    pick(postgresPromptState, firebasePromptState).setPromptStatus(postId, status);

export const incrementPromptReplyCount = (rootPostId: string): Promise<void> =>
    pick(postgresPromptState, firebasePromptState).incrementPromptReplyCount(rootPostId);

// --- user_app_state + voicemail_extensions ---------------------------------

export const getVoicemailRouting = (uid: string): Promise<VoicemailRouting> =>
    pick(postgresVoicemail, firebaseVoicemail).getVoicemailRouting(uid);

export const setDefaultPrompt = (uid: string, postId: string | null): Promise<void> =>
    pick(postgresVoicemail, firebaseVoicemail).setDefaultPrompt(uid, postId);

export const setPromptExtension = (
    uid: string,
    postId: string,
    extension: string | null,
): Promise<void> =>
    pick(postgresVoicemail, firebaseVoicemail).setPromptExtension(uid, postId, extension);

/**
 * Re-exported so callers need one import rather than two, and so the error
 * classes a route does `instanceof` against provably come from the same module
 * as the ones the active binding throws — see `lib/ports/voicemail-routing.ts`.
 */
export { EXTENSION_PATTERN } from '@vox-pop/shared/types/voicemail';
export { ExtensionTakenError, TooManyExtensionsError } from './voicemail-routing.js';

// --- connector_configs and screening_rules ---------------------------------
//
// These two already had ports (`@vox-pop/hosted/ports/*`), so the selection is
// an object rather than a set of functions. The delegating wrapper exists for
// the same reason as `pick()` above: the service singletons below are
// constructed at import time, so binding one implementation into them directly
// would fix the choice at import time too.

const connectorConfigDependencies: ConnectorConfigDependencies = {
    getConfig: (...args) =>
        pick(postgresConnectorConfigDependencies, firebaseConnectorConfigDependencies).getConfig(...args),
    saveConfig: (...args) =>
        pick(postgresConnectorConfigDependencies, firebaseConnectorConfigDependencies).saveConfig(...args),
    updateConfig: (...args) =>
        pick(postgresConnectorConfigDependencies, firebaseConnectorConfigDependencies).updateConfig(...args),
    deleteConfig: (...args) =>
        pick(postgresConnectorConfigDependencies, firebaseConnectorConfigDependencies).deleteConfig(...args),
    now: () => pick(postgresConnectorConfigDependencies, firebaseConnectorConfigDependencies).now(),
};

const screeningDependencies: ScreeningRuleDependencies = {
    listRules: (...args) =>
        pick(postgresScreeningDependencies, firebaseScreeningDependencies).listRules(...args),
    getRule: (...args) =>
        pick(postgresScreeningDependencies, firebaseScreeningDependencies).getRule(...args),
    createRule: (...args) =>
        pick(postgresScreeningDependencies, firebaseScreeningDependencies).createRule(...args),
    updateRule: (...args) =>
        pick(postgresScreeningDependencies, firebaseScreeningDependencies).updateRule(...args),
    deleteRule: (...args) =>
        pick(postgresScreeningDependencies, firebaseScreeningDependencies).deleteRule(...args),
    now: () => pick(postgresScreeningDependencies, firebaseScreeningDependencies).now(),
    newId: () => pick(postgresScreeningDependencies, firebaseScreeningDependencies).newId(),
};

/**
 * The storage-agnostic services from `@vox-pop/hosted`, bound to whichever
 * implementation `DATABASE_URL` selects.
 *
 * These replace `adapters/outbound/firebase/{connector-config,screening}-service.ts`,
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
// and no second flag, which is why `selectedStore()` is not `wave2Store()`.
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
        pick(postgresReplyAppEnrichmentDependencies, firebaseReplyAppEnrichmentDependencies).getEnrichment(...args),
    getEnrichments: (...args) =>
        pick(postgresReplyAppEnrichmentDependencies, firebaseReplyAppEnrichmentDependencies).getEnrichments(...args),
    setEnrichment: (...args) =>
        pick(postgresReplyAppEnrichmentDependencies, firebaseReplyAppEnrichmentDependencies).setEnrichment(...args),
    listByAiStatus: (...args) =>
        pick(postgresReplyAppEnrichmentDependencies, firebaseReplyAppEnrichmentDependencies).listByAiStatus(...args),
};

/** Per-viewer CRM about a person: label, notes, tags, and the alias set. */
const personEnrichmentsDependencies: PersonEnrichmentsDependencies = {
    getEnrichment: (...args) =>
        pick(postgresPersonEnrichmentsDependencies, firebasePersonEnrichmentsDependencies).getEnrichment(...args),
    setEnrichment: (...args) =>
        pick(postgresPersonEnrichmentsDependencies, firebasePersonEnrichmentsDependencies).setEnrichment(...args),
    appendAlias: (...args) =>
        pick(postgresPersonEnrichmentsDependencies, firebasePersonEnrichmentsDependencies).appendAlias(...args),
    listViewerEnrichments: (...args) =>
        pick(postgresPersonEnrichmentsDependencies, firebasePersonEnrichmentsDependencies).listViewerEnrichments(...args),
};

/** The SIP reverse-index. Reads `connector_configs`; writes nothing. */
const callForwardingDependencies: CallForwardingDependencies = {
    findUidByPhoneNumber: (...args) =>
        pick(postgresCallForwardingDependencies, firebaseCallForwardingDependencies).findUidByPhoneNumber(...args),
    findUidByDedicatedNumber: (...args) =>
        pick(postgresCallForwardingDependencies, firebaseCallForwardingDependencies).findUidByDedicatedNumber(...args),
};

/**
 * The Wave 2 services, bound to whichever implementation `DATABASE_URL` selects.
 *
 * These replace `adapters/outbound/firebase/{reply-app-enrichment,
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
}): Promise<void> => pick(postgresPeople, firebasePeople).recordPersonReply(input);

export const listPeople = (ownerUid: string, limit?: number): Promise<PersonRollup[]> =>
    pick(postgresPeople, firebasePeople).listPeople(ownerUid, limit);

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
    pick(postgresRefreshTokens, firebaseRefreshTokens).createRefreshToken(...args);

export const rotateRefreshToken = (
    token: string,
): ReturnType<typeof postgresRefreshTokens.rotateRefreshToken> =>
    pick(postgresRefreshTokens, firebaseRefreshTokens).rotateRefreshToken(token);

export const revokeRefreshFamily = (familyId: string): Promise<void> =>
    pick(postgresRefreshTokens, firebaseRefreshTokens).revokeRefreshFamily(familyId);

export const revokeRefreshTokenFamily = (token: string): Promise<void> =>
    pick(postgresRefreshTokens, firebaseRefreshTokens).revokeRefreshTokenFamily(token);

/**
 * Pure prefix check — no I/O, and identical in both bindings.
 *
 * Routed through `pick()` anyway. A store-free function does not need a switch,
 * but binding it to one implementation by hand would make this the single line
 * in the file that has to be revisited when the other half is deleted, in
 * exchange for saving a function call.
 */
export const isRefreshToken = (token: string): boolean =>
    pick(postgresRefreshTokens, firebaseRefreshTokens).isRefreshToken(token);

// --- the three atproto OAuth stores ----------------------------------------

export const readOAuthState = (
    key: string,
): ReturnType<typeof postgresAtproto.readOAuthState> =>
    pick(postgresAtproto, firebaseAtproto).readOAuthState(key);

export const writeOAuthState = (key: string, state: unknown): Promise<void> =>
    pick(postgresAtproto, firebaseAtproto).writeOAuthState(key, state);

export const deleteOAuthState = (key: string): Promise<void> =>
    pick(postgresAtproto, firebaseAtproto).deleteOAuthState(key);

export const readOAuthSession = (key: string): Promise<string | null> =>
    pick(postgresAtproto, firebaseAtproto).readOAuthSession(key);

export const writeOAuthSession = (key: string, ciphertext: string): Promise<void> =>
    pick(postgresAtproto, firebaseAtproto).writeOAuthSession(key, ciphertext);

export const deleteOAuthSession = (key: string): Promise<void> =>
    pick(postgresAtproto, firebaseAtproto).deleteOAuthSession(key);

export const writeHandoffCode = (
    ...args: Parameters<typeof postgresAtproto.writeHandoffCode>
): Promise<void> => pick(postgresAtproto, firebaseAtproto).writeHandoffCode(...args);

export const consumeHandoffCode = (
    code: string,
    verifier: string,
): ReturnType<typeof postgresAtproto.consumeHandoffCode> =>
    pick(postgresAtproto, firebaseAtproto).consumeHandoffCode(code, verifier);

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
    pick(postgresProfileRead, firebaseProfileRead).loadUserProfile(uid);

export const loadUserProfiles = (uids: string[]): Promise<Map<string, ProfileView>> =>
    pick(postgresProfileRead, firebaseProfileRead).loadUserProfiles(uids);

export const getUserProfileByHandle = (handle: string): Promise<ProfileView | null> =>
    pick(postgresProfileRead, firebaseProfileRead).getUserProfileByHandle(handle);

export const getLinkedDid = (uid: string): Promise<string | null> =>
    pick(postgresProfileRead, firebaseProfileRead).getLinkedDid(uid);

export const listAllHandles = (): Promise<string[]> =>
    pick(postgresProfileRead, firebaseProfileRead).listAllHandles();

// --- users + handles: the identity write surface ------------------------------

export const findUserByDid = (did: string): Promise<string | null> =>
    pick(postgresIdentityWrite, firebaseIdentityWrite).findUserByDid(did);

export const ensureUserStub = (uid: string): Promise<boolean> =>
    pick(postgresIdentityWrite, firebaseIdentityWrite).ensureUserStub(uid);

export const ensureUserForPhone = (phoneNumber: string): Promise<string> =>
    pick(postgresIdentityWrite, firebaseIdentityWrite).ensureUserForPhone(phoneNumber);

export const linkPhoneToUser = (uid: string, phoneNumber: string): Promise<void> =>
    pick(postgresIdentityWrite, firebaseIdentityWrite).linkPhoneToUser(uid, phoneNumber);

export const purgeOrphanedUser = (uid: string): Promise<void> =>
    pick(postgresIdentityWrite, firebaseIdentityWrite).purgeOrphanedUser(uid);

export const resolveHandleOwner = (handle: string): Promise<string | null> =>
    pick(postgresIdentityWrite, firebaseIdentityWrite).resolveHandleOwner(handle);

export const claimHandle = (uid: string, handle: string): Promise<void> =>
    pick(postgresIdentityWrite, firebaseIdentityWrite).claimHandle(uid, handle);

export const deactivateUser = (uid: string): Promise<void> =>
    pick(postgresIdentityWrite, firebaseIdentityWrite).deactivateUser(uid);

export const setUserTier = (
    ...args: Parameters<typeof postgresIdentityWrite.setUserTier>
): Promise<void> => pick(postgresIdentityWrite, firebaseIdentityWrite).setUserTier(...args);

export const removeBlueskyIdentity = (uid: string): Promise<void> =>
    pick(postgresIdentityWrite, firebaseIdentityWrite).removeBlueskyIdentity(uid);

export const setBlueskyIdentity = (
    uid: string,
    identity: { handle: string; did: string },
): Promise<void> =>
    pick(postgresIdentityWrite, firebaseIdentityWrite).setBlueskyIdentity(uid, identity);

export const updateUserProfile = (
    uid: string,
    updates: Parameters<typeof postgresIdentityWrite.updateUserProfile>[1],
): Promise<void> =>
    pick(postgresIdentityWrite, firebaseIdentityWrite).updateUserProfile(uid, updates);

export type { ProfileWriteDto } from '../../adapters/outbound/postgres/user-identity-write.js';

// --- the user directory (what Firebase Auth was) ------------------------------

export const createAuthUser = (): Promise<string> =>
    pick(postgresUserAuth, firebaseUserAuth).createAuthUser();

export const ensureAuthUser = (
    uid: string,
    profile?: { phoneNumber?: string; displayName?: string },
): Promise<boolean> => pick(postgresUserAuth, firebaseUserAuth).ensureAuthUser(uid, profile);

export const findOrCreateAuthUserByPhone = (phoneNumber: string): Promise<string> =>
    pick(postgresUserAuth, firebaseUserAuth).findOrCreateAuthUserByPhone(phoneNumber);

export const bindPhoneToAuthUser = (
    uid: string,
    phoneNumber: string,
): ReturnType<typeof postgresUserAuth.bindPhoneToAuthUser> =>
    pick(postgresUserAuth, firebaseUserAuth).bindPhoneToAuthUser(uid, phoneNumber);

export const revokeUserSessions = (uid: string): Promise<void> =>
    pick(postgresUserAuth, firebaseUserAuth).revokeUserSessions(uid);

export const deleteAuthUser = (uid: string): Promise<void> =>
    pick(postgresUserAuth, firebaseUserAuth).deleteAuthUser(uid);

// --- the emulator-only dev fixture --------------------------------------------
//
// On the switch for the reason the Wave 4 header gives: it writes `users` and
// `handles` directly, so leaving it off would reproduce Wave 1's split-brain in
// the one place `npm run dev:stack` exercises on every boot. The route that
// calls it is emulator-gated; the binding is not, because "which store" and
// "which environment" are different questions.

export const ensureDevUser = (fixture: DevUserFixture): Promise<{ created: boolean }> =>
    pick(postgresDevFixtures, firebaseDevFixtures).ensureDevUser(fixture);

export type { DevUserFixture } from '../../adapters/outbound/firebase/dev-fixtures.js';

// --- organizations -------------------------------------------------------------
//
// This replaces `adapters/outbound/firebase/organization-service.ts`, which is
// **deleted** — the same move Waves 1 and 2 made for their five service shims,
// for the same reason: once a family has two candidate bindings, the wiring has
// to live where the choice is made, and a per-family file that binds neither
// implementation is a redirect with nothing in it. That was the last of the six
// shims § 6 counted.

const organizationDependencies: OrganizationDependencies = {
    newOrganizationId: () =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).newOrganizationId(),
    saveOrganization: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).saveOrganization(...args),
    createOrganizationWithOwner: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).createOrganizationWithOwner(...args),
    getOrganizationById: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).getOrganizationById(...args),
    getOrganizationBySlug: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).getOrganizationBySlug(...args),
    getOrganizationsForMember: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).getOrganizationsForMember(...args),
    updateOrganization: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).updateOrganization(...args),
    getMemberRole: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).getMemberRole(...args),
    listMembers: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).listMembers(...args),
    saveMember: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).saveMember(...args),
    updateMemberRole: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).updateMemberRole(...args),
    deleteMember: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).deleteMember(...args),
    newInviteId: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).newInviteId(...args),
    saveInvite: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).saveInvite(...args),
    getInviteById: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).getInviteById(...args),
    updateInviteStatus: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).updateInviteStatus(...args),
    countOrgMembers: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).countOrgMembers(...args),
    loadUser: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).loadUser(...args),
    getOrgName: (...args) =>
        pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).getOrgName(...args),
    now: () => pick(postgresOrganizationDependencies, firebaseOrganizationDependencies).now(),
};

export const organizationService = new OrganizationService(organizationDependencies);
