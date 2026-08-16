import {
    firebasePendingUploadStore,
    firebaseStagedAudioStore,
} from '../../adapters/outbound/firebase/pending-upload-store.js';
import { firebaseIdempotencyStore } from '../../adapters/outbound/firebase/idempotency-store.js';
import type { PendingUploadStore, StagedAudioStore } from './pending-uploads.js';
import type { IdempotencyStore } from './idempotency.js';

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
 * | `PendingUploadStore` | Firestore `pending_uploads` | Workers KV — native per-key TTL |
 * | `StagedAudioStore` | Cloud Storage `pending/…` | R2 |
 * | `IdempotencyStore` | Firestore `idempotency_keys` | Postgres, or a Durable Object |
 *
 * The right-hand column is `specs/future/cloudflare-migration.md` § 5's
 * expectation, not a commitment — both rows were **unplanned** there until the
 * § 2 audit found them calling `getAdminDb` from `lib/`, which is what this
 * seam fixes. Phase C picks per store; nothing above these lines changes when
 * it does.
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

/** Firestore rows for parked recordings. 10-minute TTL, enforced on read. */
export const pendingUploadStore: PendingUploadStore = firebasePendingUploadStore;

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

/** Firestore-backed Idempotency-Key claims. 24-hour TTL. */
export const idempotencyStore: IdempotencyStore = firebaseIdempotencyStore;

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
 * Which store Wave 1 reads and writes right now.
 *
 * Exported for the startup log and for tests that want to assert on the
 * selection rather than on its effects.
 */
export function wave1Store(): 'postgres' | 'firebase' {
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
 */
export function logSelectedStore(): void {
    const store = wave1Store();
    logger.info(
        { store, wave: 1 },
        store === 'postgres'
            ? '[bindings] Wave 1 adapters are reading and writing Postgres'
            : '[bindings] DATABASE_URL is unset — Wave 1 adapters are still on Firebase',
    );
}

// --- fcm_tokens ------------------------------------------------------------

export const registerFcmToken = (uid: string, token: string): Promise<void> =>
    pick(postgresFcmTokens, firebaseFcmTokens).registerFcmToken(uid, token);

export const disableFcmToken = (uid: string, token: string): Promise<void> =>
    pick(postgresFcmTokens, firebaseFcmTokens).disableFcmToken(uid, token);

export const isFcmTokenRegistered = (uid: string, token: string): Promise<boolean> =>
    pick(postgresFcmTokens, firebaseFcmTokens).isFcmTokenRegistered(uid, token);

// --- users badge counters --------------------------------------------------

export const resetBadgeCounter = (
    uid: string,
    type: Parameters<typeof postgresBadges.resetBadgeCounter>[1],
): Promise<void> => pick(postgresBadges, firebaseBadges).resetBadgeCounter(uid, type);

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
