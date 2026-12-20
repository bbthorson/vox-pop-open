import { toProfileViewBasic, type ProfileViewBasic } from 'shared/types/views';
import { loadUserProfiles } from './ports/bindings.js';

/**
 * Resolve prompt authors (Antiphony's flat `authorId`) to Vox Pop identities
 * for the composed prompt reads — the prompt-side counterpart to
 * `reply-identity.ts`.
 *
 * ## Why this exists
 *
 * Antiphony is headless about identity: it stores who wrote a post as an opaque
 * `authorId` and knows nothing about handles, which are a Vox Pop account
 * concept living in *our* `users` table. Every composed prompt read therefore
 * has to join the two, exactly as the reply reads already do.
 *
 * Until this landed, they didn't — the prompt adapter in `bff-client`
 * synthesized `{ id: authorId }` and left the rest for "app-layer hydration,
 * not wired yet". The bill came due on the share link: `apps/web`'s
 * `shareTarget()` reads `author.handle`, fell through to `author.id`, and
 * published `/@<uid>/<postId>` — a URL that `GET /api/v1/resolve/:handle`
 * cannot resolve (it matches a handle or an org slug, never a uid). So the
 * public page 404'd, the OG card rendered its fallback and the oEmbed lookup
 * missed: every shared prompt link was dead, and nothing unfurled.
 *
 * ## Always the basic projection
 *
 * Unlike `resolveReplierIdentities`, this never returns the full `ProfileView`.
 * A reply author's PII is gated on the reader owning the thread root, because
 * the whole point of the inbox is that a creator can see who answered. A prompt
 * is the opposite: it is a **public artifact**, read by anonymous visitors on
 * the capture page, by the OG card renderer and by the oEmbed route. There is
 * no viewer tier on which its author's phone number becomes appropriate, so the
 * PII is dropped here rather than gated downstream — the owner reading their
 * own dashboard has `GET /api/v1/users/me` for that.
 *
 * That also means callers need no `isOwner` argument, and cannot forget one.
 */
export async function resolvePromptAuthors(
    authorIds: string[],
): Promise<Map<string, ProfileViewBasic>> {
    const full = await loadUserProfiles(authorIds);
    const basic = new Map<string, ProfileViewBasic>();
    for (const [uid, profile] of full) basic.set(uid, toProfileViewBasic(profile));
    return basic;
}

/**
 * The author to compose onto a prompt when the `users` row is missing.
 *
 * A deactivated account, or a post whose author predates the row, still has a
 * readable prompt — the post is Antiphony's and does not vanish with the
 * profile. Falling back to the id-only profile keeps those reads working and
 * degrades to exactly the shape clients handled before hydration existed.
 *
 * A share link built from this is still broken, but it is broken for a prompt
 * whose author no longer exists, which is a different problem from the one
 * above and not one a handle can fix.
 */
export function unknownPromptAuthor(authorId: string): ProfileViewBasic {
    return toProfileViewBasic({ id: authorId });
}

/**
 * The `authorDid` a prompt read may carry, given who is reading.
 *
 * Antiphony stamps `authorDid` at create time from the author's linked DID
 * (`actingIdentity`, via `getLinkedDid`). It is shown when the author's profile
 * shows a linked identity, which since 2026-12-20 is whenever one is linked
 * (`toProfileViewBasic`), and always to the author.
 *
 * This used to follow a "show my Bluesky" opt-in, because relaying the stamp
 * unchanged published the DID of creators who had kept it off their profile.
 * The opt-in is gone, and this still keys on `author.bluesky` so the DID and
 * the profile can never disagree: an account that unlinks its identity stops
 * showing the DID on prompts written while it was linked.
 */
export function visibleAuthorDid(
    authorDid: string | undefined,
    author: ProfileViewBasic,
    viewerIsAuthor: boolean,
): string | undefined {
    if (!authorDid) return undefined;
    return viewerIsAuthor || author.bluesky ? authorDid : undefined;
}
