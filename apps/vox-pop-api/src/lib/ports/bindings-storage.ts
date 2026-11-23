import { r2StagedAudioStore } from '../../adapters/outbound/r2/staged-audio-store.js';
import { createMemoryStagedAudioStore } from '../../adapters/outbound/memory/staged-audio-store.js';
import { r2AvatarStore } from '../../adapters/outbound/r2/avatar-store.js';
import { createMemoryAvatarStore } from '../../adapters/outbound/memory/avatar-store.js';
import type { AvatarStore } from './avatar-store.js';
import { isProduction } from '../runtime-env.js';
import { isR2Configured } from '../r2.js';
import { logger } from '../logger.js';
import { postgresPendingUploadStore } from '../../adapters/outbound/postgres/pending-upload-store.js';
import { postgresIdempotencyStore } from '../../adapters/outbound/postgres/idempotency-store.js';
import { postgresRateLimitStore } from '../../adapters/outbound/postgres/rate-limit-store.js';
import type { PendingUploadStore, StagedAudioStore } from './pending-uploads.js';
import type { IdempotencyStore } from './idempotency.js';
import type { RateLimitStore } from './rate-limit.js';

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
 */
export const stagedAudioStore: StagedAudioStore = selectStagedAudioStore();

/**
 * R2 when it is configured; an in-process map when it is not and we are not in
 * production; a loud failure otherwise.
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
 * Stored profile avatars. R2 in production, an in-process map plus a dev-only
 * serving route otherwise.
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
 * The rate-limit counter. Read per call so `middleware/rate-limit.ts`'s
 * module-scoped circuit breaker is not bound to a store chosen at import time.
 */
export const rateLimitStore: RateLimitStore = {
    hit: (...args) => postgresRateLimitStore.hit(...args),
};
