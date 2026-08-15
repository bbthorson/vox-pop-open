# Replies feed — the Antiphony "inbox" query + BFF composition

> **Status:** planned · **Part of** Stream 4 F5 (dashboard read-repoint onto
> Antiphony). Companion: [`stream4-forward-plan.md`](./stream4-forward-plan.md),
> [`antiphony-data-model.md`](./antiphony-data-model.md).
>
> **Two repos.** Part A lands in the standalone **`bbthorson/antiphony`** repo
> (authoritative for all open-core/protocol work — see CLAUDE.md). Part B lands
> here (the Vox Pop BFF + dashboard). Do Part A first; Part B consumes it.

## The problem

The dashboard's default landing tab is the **Replies feed**: *all replies to the
creator's prompts*, reverse-chronological, cursor-paginated, filterable by
`status` (live/archived) and `readStatus` (read/unread). Today it's served by
core-api's legacy `GET /api/v1/replies/feed` (one indexed Firestore query over
the `replies` collection). The prompt-list + single-prompt-thread reads have
already been repointed onto the BFF (F5 vertical slice); this feed has not.

### Why it can't be a client-side fan-out

Antiphony's `GET /api/v1/posts` filters by **the viewer as author**
(`getPostsForAuthor` → `where authorId == uid`). So `GET /posts?kind=reply`
returns *replies the viewer wrote*, **not** replies *to the viewer's prompts* —
reply authors are the responders, not the creator. There is no indexed facet
today linking a reply back to the prompt author.

You *could* assemble the feed by fan-out — `GET /posts?kind=prompt`, then
`GET /posts/{id}/replies` per prompt, merge in the BFF — but that's N+1 upstream
calls and, worse, a cross-prompt reverse-chron feed can't be cursor-paginated
cheaply (you'd need a stateful k-way merge or to over-fetch every prompt's first
page). This is the AT-Proto/bsky **notifications feed** shape: a server-side
aggregated stream, not something clients assemble. So we make it a first-class
indexed query in Antiphony.

---

## Part A — Antiphony (`bbthorson/antiphony`)

Goal: expose a viewer-scoped, cursor-paginated **inbox** — "replies to posts I
authored" — returning the same hydrated `AudioPostView` shape as the other post
reads, so the BFF consumes it identically.

> File paths below reference this repo's **frozen mirror** (same layout) as a
> map; implement against the authoritative standalone repo.

### A1 — Record: add the `rootAuthorId` indexed facet

Add a storage-layer facet to `AudioPostRecordSchema`
(`packages/core` / `shared/types/audio.ts`), alongside the existing
`originAppId` / `authorId` / `orgId` / `kind` (NOT part of the public lexicon):

```ts
/** Author of this reply's thread ROOT (the prompt). Denormalized at write
 *  time so "replies to author X" is a cheap composite-index query. Set only
 *  on replies (kind === 'reply'); absent on prompts. */
rootAuthorId: z.string().optional(),
```

- **Semantics:** `rootAuthorId` = the `authorId` of the post referenced by
  `reply.root.uri`. It is the reply's *recipient* — the person whose inbox it
  lands in.
- **Naming:** `rootAuthorId` chosen over `recipientId`/`audienceId` because it's
  unambiguous and mechanically derivable. Bikeshed in review if desired, but
  keep it a top-level facet — do **not** stuff it into the `reply.root`
  StrongRef (that must stay a portable content pointer).
- Extend the record's `kind`/`reply` refine (or add one) so `rootAuthorId` is
  only allowed when `kind === 'reply'`, keeping the invariant honest.

### A2 — Write path: stamp it on reply creation

In `AudioPostService.createPost` (`packages/core/services/audio-posts.ts:78`),
when `input.reply` is present:

1. Resolve the root: `deps.getPostById(originAppId, postIdFromUri(reply.root.uri))`.
2. Stamp `rootAuthorId = rootRecord.authorId` on the new reply record.
3. If the root can't be resolved within the tenancy → reject the write (a reply
   must reference a real, same-origin root). This also validates threading.

**No backfill needed.** Existing Vox Pop data is nuke-and-reseed (per the
forward plan), so the seed writes replies through this path and every reply gets
`rootAuthorId` from day one. (If Antiphony ever has other tenants with existing
replies, that's their migration — out of scope here.)

### A3 — Index: composite for the feed query

Add to `firestore.indexes.json`, mirroring the existing
`(originAppId, authorId, createdAt)` post indexes:

```
posts: originAppId ASC, rootAuthorId ASC, createdAt DESC
```

`rootAuthorId` is reply-only, so this index already restricts to replies — no
`kind` field needed in the index.

### A4 — Service + dependency: `getInboxReplies`

Mirror `getPostsForAuthor` (`audio-posts.ts:118`) + its dependency
(`audio-posts-dependencies.ts`):

```ts
// AudioPostService
/** List replies addressed to `rootAuthorId` (origin-app-scoped), hydrated,
 *  reverse-chronological. The author's "inbox". */
async getInboxReplies(
    originAppId: string,
    rootAuthorId: string,
    viewerUid: string | null,
    opts: { limit: number; cursorId?: string },
): Promise<AudioPostView[]> {
    const records = await this.deps.getInboxReplies(originAppId, rootAuthorId, opts);
    return this.hydrateAudioPosts(records, viewerUid);   // reuses existing hydration
}
```

Dependency query: `where originAppId == … && rootAuthorId == …`,
`orderBy createdAt desc`, `startAfter(cursor doc)`, `limit`. Same cursor scheme
as `getPostsForAuthor` (cursor = last reply's post id).

### A5 — Route: `GET /api/v1/posts?rootAuthor=<id>` (FINALIZED — shipped)

> The plan originally proposed a dedicated `GET /api/v1/inbox` route. The
> **shipped design instead extended `GET /api/v1/posts` with a `rootAuthor`
> query param** — one endpoint with two modes rather than a second route. The
> "muddy auth semantics" concern the earlier draft raised didn't materialize:
> `rootAuthor` is just another facet filter, and the acting-actor header still
> scopes the tenancy, so there's no auth ambiguity.

```
GET /api/v1/posts?rootAuthor=<id>&limit=&cursor=
  (default, no rootAuthor)  → the viewer's OWN posts (kind-filterable)
  (rootAuthor set)          → replies whose thread root was authored by <id>
  → { success: true, data: { items: AudioPostView[], nextCursor } }
```

- Same envelope + `{ items, nextCursor }` pagination shape as the plain `/posts`
  list, so the BFF treats it exactly like the list/thread endpoints.
- `nextCursor` = last item's post id when the page is full, else `null`.
- The BFF passes `rootAuthor=<viewerUid>` and asserts the same viewer via
  `X-Antiphony-Acting-Actor` (service-token auth unchanged).

### A6 — Tests + OpenAPI

- Unit: reply write stamps `rootAuthorId`; inbox query returns only replies to
  the given author, reverse-chron, paginates by cursor; a viewer sees an empty
  inbox for prompts they don't own.
- Regenerate the OpenAPI surface + snapshot (the new route is documented).

**Non-goals for Part A:** org-owned prompts (a reply to an org prompt lands in
the prompt author's inbox, `rootAuthorId` = the user author; a true *org* inbox
is deferred). Read-state / status / sentiment filtering — those are Vox Pop
app-enrichment, applied in the BFF (Part B), never in Antiphony.

---

## Part B — Vox Pop BFF + dashboard (this repo, when Part A is live)

### B1 — BFF `GET /api/v1/replies/feed`

New route in `apps/vox-pop-api` that reuses the legacy path the dashboard's
`serverProxy.replies.getFeed` already calls, so Part B is a transport swap:

1. Call Antiphony `GET /api/v1/posts?rootAuthor=<viewer>&limit=&cursor=`
   (acting-actor = viewer).
2. Map each `AudioPostView` (reply) → composed reply shape via the
   [`antiphonyReplyToReplyView`](../packages/bff-client/antiphony-view-adapter.ts)
   adapter (already written for the F5 slice).
3. Merge Vox Pop app-enrichment + apply filters (see caveat).
4. Return `{ success: true, data: { items, nextCursor } }`.

**F4 caveat — filters degrade until enrichment lands.** `status`
(live/archived) and `readStatus` (read/unread) are per-reply app-state, not on
Antiphony. Until F4 relocates the reply-enrichment cluster (and a
`reply_app_state` store parallel to the existing `prompt_app_state` exists), the
feed returns replies **unfiltered** — `status`/`readStatus` become no-ops and
`isRead` defaults `false` (the adapter already does this). That's honest and
matches the rest of the F5 slice; wire the real filters when F4 lands. Note the
degradation in the route comment.

### B2 — serverProxy `getFeed` → BFF branch

Add a `bffBase()` branch to `httpImpl.replies.getFeed`
(`packages/bff-client/server-proxy-http.ts`), exactly like the three F5 methods:
when `VOXPOP_API_BASE_URL` is set, hit the BFF feed endpoint and map; else the
legacy core-api `/replies/feed`. Fetch the wire shape
(`{ items: AudioPostView[], nextCursor }`), map through
`audioPostReplyToReplyView`, return `ReplyFeedResult` (`{ items, nextCursor }`).

The SSR pre-hydration + `useReplyFeed` client hook are already shape-agnostic
(they consume `ReplyView`), so no component changes — same as the slice.

### B3 — Verify

With `VOXPOP_API_BASE_URL` pointed at the BFF and Antiphony seeded, the default
Replies tab renders the creator's inbox from Antiphony. Confirm reverse-chron
order + "load more" pagination + the thread-root `promptId` on each mapped reply.

---

## Sequence

```
Part A (bbthorson/antiphony):  A1 record facet → A2 write-stamp → A3 index
                               → A4 service/deps → A5 /posts?rootAuthor= → A6 tests/openapi
Part B (here):                 B1 BFF /replies/feed → B2 serverProxy getFeed → B3 verify
```

## Decisions (resolved)

- **Facet name** → `rootAuthorId`.
- **Route** → `GET /api/v1/posts?rootAuthor=<id>` on Antiphony (a param on the
  existing list route, not a dedicated `/inbox` route). The BFF fronts it at
  `GET /api/v1/replies/feed`. **There is no `/inbox` endpoint on either side.**
- **Deep threads** → root-only for now (replies whose thread root is the
  viewer's prompt); matches the current dashboard semantic. Revisit if
  surfacing replies-to-your-replies becomes a product need.
