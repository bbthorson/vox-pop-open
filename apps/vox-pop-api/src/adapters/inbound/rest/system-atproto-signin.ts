import { Hono } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { isValidHandle } from '../../../lib/handle-validation.js';
import { logger } from '../../../lib/logger.js';
import { importAtprotoProfile } from '../../../lib/atproto-profile-import.js';
import { ConflictError } from 'shared/errors';
import {
    avatarStore,
    createAuthUser,
    deleteAuthUser,
    ensureUserStub,
    findUserByDid,
    purgeOrphanedUser,
    refreshBlueskyHandle,
    updateUserProfile,
} from '../../../lib/ports/bindings.js';

/**
 * System-auth endpoint that completes the AT Protocol login flow.
 * Called by apps/web's `/api/v1/atproto/callback` when `state.mode === 'login'`.
 *
 * POST /api/v1/system/atproto/signin
 *   { did: string, handle?: string }
 *   → { uid: string, isNewUser: boolean }
 *
 * Finds an existing user by DID, or creates a new `users` row with an
 * auto-derived handle, and answers with the uid.
 *
 * ## The handle is optional
 *
 * Sign-in proves the DID. The handle is whatever the DID document claims,
 * kept only if it verifies both ways, and `@bbthorson/atproto-cf-auth` drops it
 * when it doesn't, which is common for `did:web` accounts and custom domains
 * mid-setup. apps/web then sends `handle: ''` (or, once it is updated, none),
 * and this route used to 400 on it: the person could not sign in at all. Now
 * a missing handle means a DID-only sign-in, and a `did:web` host stands in
 * for the handle when deriving a Vox Pop handle.
 *
 * ## Every sign-in refreshes what it knows
 *
 * - A returning user's stored handle is replaced by the freshly verified one
 *   (`refreshBlueskyHandle`), so a handle change reaches their profile.
 * - A new user's display name, bio and avatar are prefilled from their profile
 *   on the network (`atproto-profile-import.ts`), after the account exists and
 *   outside its rollback: a slow or missing profile never fails a sign-in.
 *
 * ## This route issues no credential, for anybody
 *
 * It used to accept `mintCustomToken` and answer with a custom sign-in token
 * for apps/mobile. Identity
 * phase 4 moved mobile onto the opaque `vps_` session, and credential collapse
 * phase 3c moved it again onto the session JWT — so every caller now takes the
 * `uid` and mints from the *same* place: `/system/auth/session`, web and mobile
 * alike. Mobile passes `client: 'native'`, which changes how long its refresh
 * family survives idle and nothing else.
 *
 * The `signBlob` ops precondition went with it: `createCustomToken` required the
 * runtime service account to hold `iam.serviceAccounts.signBlob`, and nothing on
 * the login path needs that role any more.
 *
 * Ported off the retiring core-api (Stream 4 F7 A2). One behavioral change
 * from the verbatim source: new users are NOT seeded a General Inbox prompt
 * here. Post-F6 the BFF reads prompts from Antiphony posts, so the legacy
 * `prompts/inbox_<uid>` seed would be invisible to every BFF read path;
 * inbox creation is deferred to first telephony use (Stream C). See
 * `user-identity-write.ts`.
 */

const DID_REGEX = /^did:[a-z0-9]+:[a-zA-Z0-9._:%-]+$/;

const BodySchema = z.object({
    did: z.string().min(1).max(512).regex(DID_REGEX, 'did must be a valid DID'),
    // '' is what apps/web sends for "no verified handle"; read it as absent.
    handle: z
        .string()
        .max(256)
        .optional()
        .transform((h) => (h ? h : undefined)),
});

/**
 * A `did:web`'s host, which names the account the way a handle would:
 * `did:web:alice.example.com` → `alice.example.com`. Null for every other
 * method, whose identifier says nothing a person would recognise.
 */
function didWebHost(did: string): string | null {
    if (!did.startsWith('did:web:')) return null;
    // A path (`did:web:example.com:user:alice`) uses `:` separators; a port is
    // percent-encoded. The host is the first segment either way.
    const host = decodeURIComponent(did.slice('did:web:'.length).split(':')[0]);
    return host || null;
}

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
    blueskyHandle: string | undefined,
    did: string,
): Promise<string> {
    // What the person is called on the network: their handle, or a did:web's
    // host. A handle-less did:plc has neither and goes straight to the fallback.
    const name = blueskyHandle ?? didWebHost(did);
    const base = name ? deriveHandle(name) : null;
    const displayName = name ? name.split('.')[0] : null;
    // Every candidate goes through the same gate `POST /users/me/handle` uses.
    // `deriveHandle` already enforces length/charset/case, but it knows nothing
    // about RESERVED_HANDLES — so `handle.bsky.social` used to auto-claim the
    // reserved handle `handle` here while the front door 400s on it. A rejected
    // candidate is simply skipped; if that empties the list, the uid fallback
    // below still lands (it can never be reserved).
    const candidates = base
        ? [
              base,
              `${base.slice(0, 18)}_2`,
              `${base.slice(0, 18)}_3`,
              `${base.slice(0, 18)}_4`,
              `${base.slice(0, 18)}_5`,
          ].filter(isValidHandle)
        : [];

    // Claim the handle and link the identity in a single transaction so a
    // handle is never claimed without its Bluesky identity (and vice
    // versa). A ConflictError rolls the whole transaction back — nothing
    // is written — so we can safely try the next candidate.
    const bluesky = { handle: blueskyHandle ?? null, did };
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

app.post('/signin', requireSystemAuth({ callers: ['web'] }), async (c) => {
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

    const { did, handle } = validation.data;

    // 1. Existing user: find by DID and return
    const existingUid = await findUserByDid(did);
    if (existingUid) {
        if (handle) {
            // Best-effort: a stale handle is not worth failing a sign-in over.
            try {
                if (await refreshBlueskyHandle(existingUid, { did, handle })) {
                    logger.info({ uid: existingUid }, '[atproto-signin] stored handle refreshed');
                }
            } catch (err) {
                logger.warn({ err, uid: existingUid }, '[atproto-signin] handle refresh failed');
            }
        }
        logger.info({ uid: existingUid }, '[atproto-signin] existing user signed in via Bluesky');
        return c.json({
            success: true,
            data: { uid: existingUid, isNewUser: false },
        });
    }

    // 2. New user: create the user record, set up profile
    let uid: string;
    try {
        uid = await createAuthUser();
    } catch (err) {
        logger.error({ err, did }, '[atproto-signin] failed to create user record');
        return c.json(errorEnvelope(c, 'Failed to create user account'), 500);
    }

    try {
        // Creates the stub profile row (no inbox seed — see module note).
        await ensureUserStub(uid);
        // Claims the derived handle atomically and links the Bluesky identity
        const claimedHandle = await claimHandleForNewUser(uid, handle, did);
        logger.info(
            { uid, handle: claimedHandle },
            '[atproto-signin] new user created via Bluesky',
        );
    } catch (err) {
        // Clean up all orphaned data so the DID can be safely retried.
        // Best-effort — log failures but don't surface them to the caller.
        try {
            await deleteAuthUser(uid);
        } catch {
            logger.error({ uid }, '[atproto-signin] failed to delete orphan user record');
        }
        try {
            // No `prompts/inbox_<uid>` delete — this route no longer seeds it.
            await purgeOrphanedUser(uid);
        } catch (cleanupErr) {
            logger.error({ cleanupErr, uid }, '[atproto-signin] failed to clean up orphan user data');
        }
        logger.error({ err, uid }, '[atproto-signin] failed to set up new user profile');
        return c.json(errorEnvelope(c, 'Failed to initialize user profile'), 500);
    }

    // 3. Prefill from the network profile. The account already exists, so
    //    nothing here may undo it: a failure leaves the derived defaults.
    try {
        const imported = await importAtprotoProfile(uid, did, { avatarStore });
        if (Object.keys(imported).length > 0) {
            await updateUserProfile(uid, imported);
            logger.info({ uid, fields: Object.keys(imported) }, '[atproto-signin] profile prefilled');
        }
    } catch (err) {
        logger.warn({ err, uid }, '[atproto-signin] profile prefill failed');
    }

    return c.json({
        success: true,
        data: { uid, isNewUser: true },
    });
});

export { app as systemAtprotoSigninRoute };
