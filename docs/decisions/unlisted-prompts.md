# Unlisted prompts — decision record

**Status:** Shipped 2026-12-14, personal prompts only.

## Decision

A creator can **unlist** one of their personal prompts. An unlisted prompt is
public to anyone with its link and absent from every list a stranger can read.
It is not private, and the product says so ("Unlisted link"; "stays off your
profile, but the link is not private").

| Surface | Listed prompt | Unlisted prompt |
|---|---|---|
| Public profile (`/@handle`), profile OG card count, `sitemap.xml` | Shown | Left out |
| Prompt page (`/@handle/{id}`), embed, OG card, oEmbed | Served | Served, page sends `noindex` (meta and `X-Robots-Tag`) |
| Replies | Taken | Taken |
| The author's dashboard (`GET /prompts`) | Shown | Shown, badged "Unlisted" |

## Free, and chosen at creation

- **Free** (decided 2026-12-14). It costs nothing to serve, so there is no gate
  (`docs/features.yaml` → `prompts.unlisted`, `paid: false`).
- **The create form asks.** "Show on my profile" is ticked by default; unticking
  it sends `visibility: "unlisted"` with `POST /prompts`, and the BFF records it
  straight after Antiphony makes the post, before anything else. Sending it with
  the create rather than as a follow-up PATCH means the prompt is never on the
  profile at all, apart from the milliseconds between those two writes.
- **If that write fails**, the prompt already exists, so the request does not
  fail (a retry would publish a second copy). The response says
  `visibility: "public"`, and the form warns the creator to unlist it by hand.
- **Mobile is not done**: no checkbox, toggle or badge yet. The note is in
  `apps/mobile/README.md` § What is built vs. TODO.

## How it is enforced

- **One list to filter.** The profile page, the profile OG card and the sitemap
  are all built from `GET /api/v1/prompts/by-author/{authorId}`, which drops a
  prompt whose `prompt_app_state.unlisted_at` is set — for **every** caller, its
  author included. The author's complete list is the authenticated
  `GET /api/v1/prompts`, which only ever returns the caller's own prompts. So no
  route lets anyone list someone else's unlisted prompts, and the public list
  needs no auth: whatever it returns is already on a public page.
- **Antiphony refuses an anonymous list.** Its `listPosts` answers 401 without
  a service token, so the BFF's filtered route is the only public list.
  Antiphony's single-post read is anonymous, which is what "anyone with the
  link" means here.
- **The owner sets it**, through `PATCH /api/v1/prompts/{postId}/visibility`
  (`public` | `unlisted`), guarded by `checkPromptOwnership`. The Antiphony post
  is not touched.
- **Every prompt read carries `visibility`**, the anonymous one included
  (`PromptViewPublic.visibility`, public contract 0.4.2), because the capture
  page needs it to send `noindex`.

## Who else can list them (checked 2026-12-14)

Read from the `bbthorson/antiphony` source and its storage contract tests, not
against the live API:

- **Another Antiphony tenant cannot.** The acting-actor header is an unverified
  claim, but the tenant comes from the verified service-auth token (its `iss`
  becomes `originAppId`), and `listPosts` filters storage on
  `origin_app_id = $1 and author_id = $2` (and on `root_author_id` for the
  reply feed). Naming one of our users from another tenant returns that
  tenant's own posts under the id, which is normally nothing.
- **Inside our tenant, the BFF is the whole guard.** Antiphony trusts any
  request signed with Vox Pop's key to act as any Vox Pop user, and does not
  tie `rootAuthor` to the acting user. Every `rootAuthor` read here passes the
  signed-in viewer's own uid (`lib/reply-feed.ts`, `replies.ts`, `exports.ts`,
  the MCP tools). The one read that names someone else as the acting user is
  `GET /prompts/by-author/{authorId}`, which is exactly the list this feature
  filters. A new route that sets `actingActor` or `rootAuthor` to anything but
  the viewer reopens this, and needs the same review.
- **Flat posts are public by URI** through Antiphony's `getPost`/`getThread`,
  to anonymous callers and any atproto service, with no listing by author.
  That is what "anyone with the link" rests on. Anything private belongs in a
  space, as replies to personal prompts already are.

## Why app state, and why not `status`

Whether our profile page lists a prompt is a fact about a Vox Pop surface, not
about the audio, so it is app state (`prompt_app_state`, migration 0022), not
Antiphony's. It is its own column rather than a value of `status`, because
`status` decides whether a prompt takes replies and an unlisted prompt still
does, and rather than `moderation_hidden_at`, which is an operator's and which
the owner cannot undo.

## Why personal prompts only

`specs/organizations.md` § 1 held that a prompt is always public and that making
one unlisted "would be a new product decision". This is that decision, narrowed:
an org's prompts are public records on the group host (opensocial.fyi for the
prototype), which anyone can enumerate there with `listRecords`, so Vox Pop
cannot keep the promise for them. The route refuses a prompt whose author is
not the caller's own uid. Org prompts are not scoped yet anyway; revisit when
they are, likely by moving an unlisted org prompt into a space.

**Revisited 2026-12-15.** Org prompts can be unlisted now, but only when the org
allows it: an org setting, `allowMemberUnlisting`, off by default and changed by
the org's owners and admins (`specs/organizations.md` § 3, "Unlisting org
prompts"). The limit above still holds and is the reason the default is off:
until the group host authors its prompts in a space, an unlisted org prompt is
off Vox Pop's profiles but not hidden from someone enumerating the host.

## Limits, known and accepted

- **A link is not a secret.** Post ids are timestamp-based TIDs: impractical to
  guess blind, but anyone who has a link can forward it.
- **Unlisting is not instant everywhere.** The sitemap is memoized for six hours
  and CDN-cached for a day, and a search engine drops an already-indexed page
  only once it re-crawls it and sees `noindex`.
- **The profile reads one page.** `getCachedUserProfileData` fetches the first
  100 prompts and the BFF filters after the page is cut, so a creator with many
  unlisted (or archived) prompts can see fewer than 100 listed ones on their
  profile. Fix by following `nextCursor` if it ever matters.
