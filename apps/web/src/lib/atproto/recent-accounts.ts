import { createRecentAccounts, type RecentAccounts } from '@bbthorson/atproto-cf-auth/client';
import { z } from 'zod';

/**
 * Accounts this browser has signed in with, drawn as one-tap "Continue as"
 * cards above the handle field on /login.
 *
 * Device-only (`localStorage`) and holds no credential: DID, handle, display
 * name and an https avatar URL, which is what the card needs and what the
 * public Bluesky profile already shows. Signing out keeps the card; its ✕
 * forgets it. That is the same contract Bluesky's own sign-in screen has.
 *
 * ## How an account gets here
 *
 * Only a sign-in the server completed adds one. The login branch of
 * `/api/v1/atproto/callback` sets {@link SIGNED_IN_ACCOUNT_COOKIE} next to the
 * session cookies, carrying the DID the authorization server vouched for and
 * the handle it resolved to. `RememberSignedInAccount` (mounted in
 * `AuthenticatedProviders`) reads it on the next page, stores the account and
 * deletes the cookie.
 *
 * The alternative, remembering what was typed when the button was pressed,
 * would store an account nobody proved: an abandoned or failed sign-in would
 * leave a card for a handle that never signed in here.
 */

/** Readable by script on purpose, and short-lived: it exists for one page load. */
export const SIGNED_IN_ACCOUNT_COOKIE = 'vp_atproto_signed_in';
export const SIGNED_IN_ACCOUNT_MAX_AGE_SECONDS = 300;

const SignedInAccountSchema = z.object({
    did: z.string().startsWith('did:'),
    handle: z.string().min(1).optional(),
});
export type SignedInAccount = z.infer<typeof SignedInAccountSchema>;

/** The cookie value for a completed sign-in. Server side, in the callback. */
export function encodeSignedInAccount(account: SignedInAccount): string {
    return encodeURIComponent(JSON.stringify(account));
}

/** Parse the cookie value; `null` for anything that isn't one. */
export function decodeSignedInAccount(value: string): SignedInAccount | null {
    try {
        const parsed = SignedInAccountSchema.safeParse(JSON.parse(decodeURIComponent(value)));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

let accounts: RecentAccounts | undefined;

/**
 * The one store for the app, created on first use in the browser. One
 * instance, so the login widget hears a `forget` or `remember` made anywhere.
 */
export function getRecentAccounts(): RecentAccounts {
    accounts ??= createRecentAccounts({ key: 'vox-pop:recent-accounts', max: 3 });
    return accounts;
}
