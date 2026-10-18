import { toProfileViewBasic, type ProfileView } from 'shared/types/views';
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
): Promise<Map<string, ProfileView>> {
    const full = await loadUserProfiles(authorIds);
    const basic = new Map<string, ProfileView>();
    // `ProfileViewBasic` is a strict subset of `ProfileView` (every field past
    // `id` is optional on both), so the narrowed shape still satisfies the
    // response schema the routes declare.
    for (const [uid, profile] of full) basic.set(uid, toProfileViewBasic(profile) as ProfileView);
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
export function unknownPromptAuthor(authorId: string): ProfileView {
    return toProfileViewBasic({ id: authorId }) as ProfileView;
}

/**
 * The `authorDid` a prompt read may carry, given who is reading.
 *
 * Antiphony stamps `authorDid` at create time from the author's linked DID
 * (`actingIdentity`, via `getLinkedDid`), and deliberately ignores
 * `showBlueskyPublicly`: the stamp records authorship, which the display
 * preference does not change. Relaying it unchanged, though, published the DID
 * of every creator who had chosen to keep their Bluesky account off their
 * profile, to anyone holding a prompt id. The opt-out held on the profile and
 * leaked one hop away.
 *
 * So the stamp is only shown to the author, or to anyone else while the author
 * shows Bluesky publicly, which is exactly when `author.bluesky` survives the
 * basic projection (`toProfileViewBasic`). It is the author's CURRENT choice
 * that decides: turning the toggle off hides the DID on prompts written while
 * it was on.
 *
 * `author` must be what `resolvePromptAuthors` returned, never a wider profile:
 * a full one carries `bluesky` whatever the toggle says.
 */
export function visibleAuthorDid(
    authorDid: string | undefined,
    author: ProfileView,
    viewerIsAuthor: boolean,
): string | undefined {
    if (!authorDid) return undefined;
    return viewerIsAuthor || author.bluesky ? authorDid : undefined;
}
