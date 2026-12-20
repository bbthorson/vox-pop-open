---
status: design
last_validated: 2026-12-20
---

# Posting prompts to Bluesky, and showing Bluesky's replies

> **Status: design, for review (2026-12-20).** Nothing here is built. This
> is Phase 3 of [`social-video-revival.md`](social-video-revival.md) § 7 (post
> the audiogram for the creator), plus what that phase leaves out: bringing the
> conversation on Bluesky back to the prompt page. Read § 2 and § 5 of that spec
> first. They explain why the post is a video and why it is a two-post thread,
> and this spec does not repeat them.

## 1. What this is for

A creator records a prompt and wants their Bluesky followers to hear it and
answer. Today they download the audiogram, open Bluesky, attach it, type the
link and post. That is three apps and a file, and most creators stop partway.

This spec covers two things:

1. **Post to Bluesky.** One button in the share dialog posts the rendered
   audiogram as a two-post thread from the creator's own Bluesky account.
2. **Bluesky replies on the prompt page.** People who answer in text on
   Bluesky show up under the prompt, linked back to Bluesky. Listeners can
   then see the conversation, and the prompt page doesn't look empty when
   that's where the talking happened.

It follows the atproto product guidelines: posts land in the creator's own
repo, the app asks for the narrowest permission that does the job, and it links
back to the network rather than copying it.

## 2. Decisions

### 2.1 Opt-in, with its own permission

Sign-in stays as it is: scope `atproto`, which proves identity and grants
nothing else, and the tokens are revoked at once. **No existing user is asked to
consent again.** A creator who wants posting connects it separately, from the
share dialog or Settings → Channels, and sees a consent screen that asks only for
posting.

`@bbthorson/atproto-cf-auth` already has the shape for this. `extraScopes` are
declared once in the client metadata, but a given sign-in asks for them only
when it passes `extraScope`. The posting connection passes it; every other
sign-in doesn't.

The permissions asked for:

| Permission | Why |
| :--- | :--- |
| `repo:app.bsky.feed.post?action=create&action=delete` | Write the two posts. Delete them again from Vox Pop when the creator asks (§ 2.5). |
| `blob:video/*` | The audiogram. |
| `blob:image/*` | The link card's thumbnail on post 2. |
| `blob:text/vtt` | The captions file on the video embed. |
| `rpc:com.atproto.repo.uploadBlob?aud=*` | Only if the video has to go through `video.bsky.app` (§ 6, P0). The PDS gates the service-auth token the video service needs on exactly this permission: `aud` is the creator's own PDS, unknown in advance, hence `*`. |

No follow, like, repost, profile, list or DM permission. Strings are to be
checked against the current permissions spec in the spike, as some PDSes may
refuse a granular scope (the library falls back to `scope` alone then, which
here means posting isn't available on that PDS, and the dialog says so).

### 2.2 Keeping the session

Posting needs the OAuth session to outlive the sign-in, which identity mode
doesn't allow: it revokes the tokens in the callback. Two ways to fix that:

- **(a) Recommended: a library change.** In identity mode, keep the session
  when the sign-in carried an `extraScope`, and revoke it as now for every
  other sign-in. `auth.restore(did)` then returns it. One OAuth client, one
  metadata document, one consent vocabulary. The library is ours, so this is
  a minor release of `@bbthorson/atproto-cf-auth`.
- (b) A second client instance in session mode, at its own base path. It works
  without touching the library, but it is two client ids for one app, and a
  PDS shows the user two different apps.

The session lives in the store sign-in already uses (`bffAuthStore()`, whose
rows are encrypted with a key derived from `SESSION_ENCRYPTION_KEY`), keyed by
DID. Make the client **confidential** (`privateKeys`), because authorization
servers give confidential clients much longer refresh lifetimes. Otherwise a
creator who posts once a fortnight would have to reconnect every time.

**Disconnect** revokes the tokens and deletes the session. So do account
deletion and erasure (`apps/vox-pop-api/src/lib/account-erasure.ts` gains a step),
and so does unlinking Bluesky in Settings.

### 2.3 Where the post is made

The audiogram is rendered in the browser (`apps/web/src/lib/share-video/`).
Posting runs on apps/web's server, beside sign-in, because the OAuth library
and its DPoP keys live there:

1. The browser POSTs the mp4, the WebVTT captions, the alt text and the post
   text to a new same-origin route on apps/web. It joins `SAME_ORIGIN_PATHS`
   in `packages/bff-client/client.ts`.
2. The route checks the session cookie, and asks the BFF whether this user
   owns the prompt (`checkPromptOwnership` in `apps/vox-pop-api/src/lib/prompt-ownership.ts`, as the audio route does).
3. It restores the OAuth session for the user's linked DID, uploads the blobs,
   creates post 1 (video, text with a link facet, `langs`) and post 2 (a reply
   carrying `app.bsky.embed.external` to the prompt page).
4. It tells the BFF the two post URIs (§ 2.4) and returns the link to post 1.

The file is at most about 22 MB at the 90-second cap (`format.ts`), under the
Worker's request limit. Rate limit: `hourly`, plus at most one Bluesky post per
prompt unless the creator deletes the earlier one first.

The post text uses what the dialog already shows: the prompt title, or the
creator's own words (editable, at most 300 graphemes), then "Reply with your
voice:" and the link from `promptPublicUrl()` as a real facet. Alt text comes
from the transcript, as § 6.2 of the video spec already produces it.

### 2.4 What Vox Pop stores

Per prompt, in `prompt_app_state`: the URI and CID of both posts, the DID
that posted them, and when. That is what the replies (§ 3) read, what stops
a second post, and what lets the creator delete. The post itself is the
creator's and lives only in their repo. Nothing on Antiphony changes: the
prompt's canonical record is still `dev.antiphony.audio.post` under the app DID.

### 2.5 Deleting

"Remove from Bluesky" in the share dialog deletes both posts and clears the
stored URIs. Deleting a prompt in Vox Pop asks whether to delete the Bluesky
posts too, and defaults to yes.

**An operator takedown never touches the creator's Bluesky posts.** They are the
creator's speech on another service, and Vox Pop's moderation covers Vox Pop.
After a takedown, the prompt link in the post shows "not found". That's enough.

### 2.6 Not gated

Posting spends nothing of ours per use: the render is client-side and the upload
is to the creator's PDS. By `docs/feature-gates.md`, there's no gate.

## 3. Bluesky replies on the prompt page

### 3.1 What shows

Under the prompt's own replies, a section **"On Bluesky"** lists the replies to
post 1 and post 2: avatar, display name, handle, text, time. Each one links to
the post on bsky.app, and the heading links to the thread. It's read-only, and
nothing about it pretends to be a Vox Pop reply. A Bluesky reply is text, and a
Vox Pop reply is a recording: two different things, both shown.

It is hidden when there are none, and the creator can turn it off per prompt.

### 3.2 Where it comes from

`app.bsky.feed.getPostThread` on Bluesky's public AppView
(`public.api.bsky.app`), unauthenticated, depth 1, for each stored post URI.
apps/public reads it server-side when the page renders, and caches it for five
minutes per prompt so a busy page makes at most a dozen AppView calls an hour.
If the AppView fails, the section is left out and the page still renders.

### 3.3 Moderation

Showing someone else's posts on our page makes them ours to moderate. So:

- **Honour the creator's threadgate.** Replies they hid on Bluesky
  (`hiddenReplies`) are hidden here too.
- **Honour Bluesky's labels.** Leave out any reply that the AppView marks with a
  `!hide` or `!takedown` label, or with any adult-content label. The public page
  is open to everyone, so the conservative reading is right.
- **Leave out blocked and not-found entries** in the thread.
- **Report goes to Bluesky.** Each reply's menu links to the post on bsky.app,
  where Bluesky's own reporting is. Vox Pop's report button (`docs/moderation.md`)
  stays for the prompt itself.
- **Creator can hide one.** A per-reply "Hide here" for the prompt's owner,
  stored in Vox Pop. It doesn't write a threadgate, which would need another
  permission.

### 3.4 Reach

The same `getPostThread` answer carries the post's like, repost, quote and reply
counts. The reach panel (`specs/prompt-reach-analytics.md`) shows them, labelled
as Bluesky's numbers. That partly closes the "reach goes blind on video posts"
gap in the video spec § 8. They are advisory like the rest of reach: nothing
that spends, gates or ranks reads them.

## 4. Privacy and consent

- Nothing is posted without the creator pressing the button on that prompt.
  There is no auto-post, no "post every new prompt" setting, and no posting
  from the server on its own.
- Replies are never posted (video spec § 1). This design has no way to.
- The stored OAuth session can write posts and nothing else. It is used only
  inside the posting route, while the creator is there.

## 5. Org prompts

Out of scope. An org prompt is published under the org's DID
(`specs/organizations.md`), and the creator's personal Bluesky account isn't
the org. Posting as an org account needs the org's own connection, and that
waits for org settings.

## 6. Phases

- **P0, spike (a day).** Change the library (§ 2.2 a) on a branch. Connect a
  test account with the extra scope. Then post one audiogram both ways: (1)
  `uploadBlob` to the PDS and then `app.bsky.embed.video`, and (2) through
  `video.bsky.app`. Check that it plays in the Bluesky app, and record which
  permission strings each way needs. Also check a non-Bluesky PDS.
- **P1, post.** Connect and disconnect, the posting route, storing the URIs,
  "Remove from Bluesky", deletion with the prompt, and the erasure step. Add a
  `docs/features.yaml` entry.
- **P2, replies on the page.** § 3.1 to § 3.3.
- **P3, reach.** § 3.4.

## 6.1 Spike results so far (2026-12-20)

- **The library change is written:** `@bbthorson/atproto-cf-auth` 0.8.0, on the
  library's `claude/keen-dijkstra-xirh6z` branch. In identity mode, a sign-in
  granted one of `extraScopes` keeps its session (`restore(did)`), and
  `onSignIn` is told `keptSession` and the granted scope. Sign-ins are stored
  under their own key until the callback decides, so an ordinary sign-in can't
  overwrite or revoke a kept session for the same DID, which a plain
  "skip the revoke" would have done. Not published to npm yet.
- **The permission strings parse and grant what § 2.1 says,** checked against
  `@atproto/oauth-scopes` 0.6.0: post create and delete, `video/mp4`,
  `image/jpeg` and `text/vtt` uploads, the service-auth token for `uploadBlob`;
  and not a profile update, an audio upload or a follow.
- **The video service path is understood.** The PDS hands out the service-auth
  token only to a session holding `rpc:com.atproto.repo.uploadBlob` for that
  audience (`getServiceAuth` in Bluesky's PDS). `app.bsky.embed.video` takes an
  mp4 up to 300 MB with up to 20 caption files.
- **Not yet answered, and needs a real account:** whether a direct
  `uploadBlob` plays in Bluesky, and whether either path works from a
  non-Bluesky PDS. `apps/web/scripts/bluesky-post-spike.mjs` posts a share
  video both ways from a test account with an app password, and deletes the
  posts afterwards.

## 7. Open questions for the maintainer

1. Is "Hide here" (§ 3.3) worth building in P2, or is honouring the creator's
   own Bluesky hides enough to start?
2. Should the dialog offer only the square format for Bluesky, or let the
   creator choose vertical too?
3. Does the "Post to Bluesky" button appear only for creators who signed in
   with Bluesky, or also offer "connect a Bluesky account" to anyone? Every
   creator signs in with atproto today, so the question is really about
   accounts on non-Bluesky PDSes, whose posts Bluesky still shows.
