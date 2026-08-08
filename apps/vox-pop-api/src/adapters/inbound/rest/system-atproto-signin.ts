import { Hono } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import {
    findUserByDid,
    ensureUserStub,
    updateUserProfile,
    purgeOrphanedUser,
} from '../../outbound/firebase/user-identity-write.js';
import {
    mintCustomToken,
    createAuthUser,
    deleteAuthUser,
} from '../../outbound/firebase/user-auth.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { isValidHandle } from '../../../lib/handle-validation.js';
import { logger } from '../../../lib/logger.js';
import { ConflictError } from 'shared/errors';

/**
 * System-auth endpoint that completes the AT Protocol login flow.
 * Called by apps/web's `/api/v1/atproto/callback` when `state.mode === 'login'`.
 *
 * POST /api/v1/system/atproto/signin
 *   { did: string, handle: string, mintCustomToken?: boolean }
 *   → { uid: string, isNewUser: boolean, customToken?: string }
 *
 * Finds an existing user by DID, or creates a new Firebase Auth user +
 * Firestore profile with an auto-derived handle, and answers with the uid.
 *
 * ## `mintCustomToken` is for apps/mobile only
 *
 * A Firebase custom token exists to be exchanged for an ID token by the
 * Firebase **client** SDK, which apps/mobile still runs. apps/web does not:
 * identity phase 2 gave it a session JWT this service signs directly
 * (`/system/auth/session`), so the browser login path asks for no custom token
 * and the flag defaults off.
 *
 * Defaulting off rather than on matters — minting is not free. It costs a
 * `signBlob` round trip, and it produces a bearer-shaped credential that, if it
 * leaked, is a full sign-in for that uid. Issuing one on a path with nothing to
 * exchange it is pure risk.
 *
 * Ported off the retiring core-api (Stream 4 F7 A2). One behavioral change
 * from the verbatim source: new users are NOT seeded a General Inbox prompt
 * here. Post-F6 the BFF reads prompts from Antiphony posts, so the legacy
 * `prompts/inbox_<uid>` seed would be invisible to every BFF read path;
 * inbox creation is deferred to first telephony use (Stream C). See
 * `user-identity-write.ts`.
 *
 * ## Ops precondition (mobile path only)
 *
 * `createCustomToken` requires the runtime service account to have
 * `iam.serviceAccounts.signBlob` (role: Service Account Token Creator).
 * The BFF runs on Cloud Run under `firebase-app-hosting-compute@…`. Since
 * phase 2 the browser login path no longer touches it, so a missing role now
 * breaks only apps/mobile sign-in rather than all of them.
 */

const DID_REGEX = /^did:[a-z0-9]+:[a-zA-Z0-9._:%-]+$/;

const BodySchema = z.object({
    did: z.string().min(1).max(512).regex(DID_REGEX, 'did must be a valid DID'),
    handle: z.string().min(1).max(256),
    /**
     * Mint a Firebase custom token alongside the uid. apps/mobile sets this;
     * apps/web does not. See the module note.
     */
    mintCustomToken: z.boolean().optional().default(false),
});

/**
 * Derive a Vox Pop handle from a Bluesky handle.
 * 'brad.bsky.social' → 'brad', 'user.custom.domain' → 'user'
 */
function deriveHandle(blueskyHandle: string): string {
    const base = blueskyHandle.split('.')[0].toLowerCase();
    const sanitized = base.replace(/[^a-z0-9_]/g, '_');
    const padded = sanitized.length < 3 ? sanitized.padEnd(3, '0') : sanitized;
    return padded.slice(0, 20);
}

/**
 * Try to claim a Vox Pop handle for a new user. Attempts base, base_2…base_5,
 * then falls back to a uid-derived handle that can never collide.
 */
async function claimHandleForNewUser(
    uid: string,
    blueskyHandle: string,
    did: string,
): Promise<string> {
    const base = deriveHandle(blueskyHandle);
    const displayName = blueskyHandle.split('.')[0];
    // Every candidate goes through the same gate `POST /users/me/handle` uses.
    // `deriveHandle` already enforces length/charset/case, but it knows nothing
    // about RESERVED_HANDLES — so `handle.bsky.social` used to auto-claim the
    // reserved handle `handle` here while the front door 400s on it. A rejected
    // candidate is simply skipped; if that empties the list, the uid fallback
    // below still lands (it can never be reserved).
    const candidates = [
        base,
        `${base.slice(0, 18)}_2`,
        `${base.slice(0, 18)}_3`,
        `${base.slice(0, 18)}_4`,
        `${base.slice(0, 18)}_5`,
    ].filter(isValidHandle);

    // Claim the handle and link the identity in a single transaction so a
    // handle is never claimed without its Bluesky identity (and vice
    // versa). A ConflictError rolls the whole transaction back — nothing
    // is written — so we can safely try the next candidate.
    const bluesky = { handle: blueskyHandle, did };
    for (const candidate of candidates) {
        try {
            await updateUserProfile(uid, { handle: candidate, displayName, bluesky });
            return candidate;
        } catch (err) {
            if (err instanceof ConflictError) continue;
            throw err;
        }
    }

    // Guaranteed-unique fallback — uid prefix is unique, can't collide.
    // 15 chars of uid keeps max length at 20 (5-char 'user_' prefix).
    const fallback = `user_${uid.slice(0, 15).toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
    await updateUserProfile(uid, { handle: fallback, displayName, bluesky });
    return fallback;
}

const app = new Hono();

app.post('/signin', requireSystemAuth(), async (c) => {
    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const validation = BodySchema.safeParse(body);
    if (!validation.success) {
        return c.json(
            errorEnvelope(c, 'Invalid request body', { issues: validation.error.issues }),
            400,
        );
    }

    const { did, handle, mintCustomToken: wantsCustomToken } = validation.data;

    // 1. Existing user: find by DID and return
    const existingUid = await findUserByDid(did);
    if (existingUid) {
        const customToken = wantsCustomToken ? await mintCustomToken(existingUid) : undefined;
        logger.info({ uid: existingUid }, '[atproto-signin] existing user signed in via Bluesky');
        return c.json({
            success: true,
            data: { uid: existingUid, isNewUser: false, ...(customToken ? { customToken } : {}) },
        });
    }

    // 2. New user: create Firebase Auth user, set up profile
    let uid: string;
    try {
        uid = await createAuthUser();
    } catch (err) {
        logger.error({ err, did }, '[atproto-signin] failed to create Firebase Auth user');
        return c.json(errorEnvelope(c, 'Failed to create user account'), 500);
    }

    try {
        // Creates the Firestore stub doc (no inbox seed — see module note).
        await ensureUserStub(uid);
        // Claims the derived handle atomically and links the Bluesky identity
        const claimedHandle = await claimHandleForNewUser(uid, handle, did);
        const customToken = wantsCustomToken ? await mintCustomToken(uid) : undefined;
        logger.info(
            { uid, handle: claimedHandle },
            '[atproto-signin] new user created via Bluesky',
        );
        return c.json({
            success: true,
            data: { uid, isNewUser: true, ...(customToken ? { customToken } : {}) },
        });
    } catch (err) {
        // Clean up all orphaned data so the DID can be safely retried.
        // Best-effort — log failures but don't surface them to the caller.
        try {
            await deleteAuthUser(uid);
        } catch {
            logger.error({ uid }, '[atproto-signin] failed to delete orphan Firebase Auth user');
        }
        try {
            // No `prompts/inbox_<uid>` delete — this route no longer seeds it.
            await purgeOrphanedUser(uid);
        } catch (cleanupErr) {
            logger.error({ cleanupErr, uid }, '[atproto-signin] failed to clean up orphan Firestore documents');
        }
        logger.error({ err, uid }, '[atproto-signin] failed to set up new user profile');
        return c.json(errorEnvelope(c, 'Failed to initialize user profile'), 500);
    }
});

export { app as systemAtprotoSigninRoute };
