---
status: design
last_validated: 2026-10-28
---

# Social video — posting a prompt to Bluesky as something that plays

> **Status: Phase 1 passed, Phase 2 implemented (2026-09-25).** The spike
> produced a playable H.264 + AAC mp4 on Android Chrome at ~6× real time.
> "Download share video" now lives in `SharePromptDialog`
> (`apps/web/src/components/features/dashboard/ShareVideoSection.tsx`, pipeline
> in `apps/web/src/lib/share-video/`). The audio bytes come through the BFF's
> author-only `GET /api/v1/prompts/{postId}/audio`, not from Antiphony directly
> — § 8. The `docs/features.yaml` row (`enrichment.social-video`) is
> `status: shipped`. Phase 3 is not started. The prior implementation was deleted
> 2026-08-14 — see `docs/tech-debt.md` § Deferred Features.
>
> **What changed since that deletion:** nothing about the old code is worth
> reviving, but the *reason* to want it got sharper, and two of its blockers
> quietly went away. Prompts are now capped at 90 seconds
> (`packages/shared/types/audio-limits.ts`), which makes the render a fixed,
> predictable job instead of an open-ended one. And Antiphony's transcript
> carries **time-coded segments**, which is the difference between captions we
> can burn in and captions we can't.

## 1. What this is for

A creator posts a prompt link to Bluesky. Today that link unfurls — when it
unfurls at all — as a static card, and the audio is one click away. Almost
nobody takes the click.

The reference case is a ProPublica post: audio published as an **audiogram**, a
real video record, which autoplays muted in the feed with captions burned into
the frame. It stops the scroll because it *is* the content, not a pointer to it.

The goal here is the same shape for a prompt: something that plays in the feed,
looks unmistakably like Vox Pop, and still sends people to the capture page to
answer.

**Scope: prompts only.** Replies are explicitly out. A prompt is the creator's
own voice and theirs to publish; a reply is someone else's, and reposting it to
a public network is a consent question this design does not open. That decision
also removes the hardest product problem the old feature had.

## 2. Why it has to be a video

Bluesky's post record carries exactly **one** embed, from a closed union:

| Embed record | What it does | Plays inline? |
|---|---|---|
| `app.bsky.embed.external` | Link card: uri, title, description, `thumb` | No |
| `app.bsky.embed.images` | Up to 4 stills | No |
| `app.bsky.embed.video` | mp4 blob, transcoded to HLS by the video service | **Yes** — autoplays muted, tap for sound |

There is no oEmbed, no iframe, no player negotiation. So inline playback means a
video record, full stop. Two consequences fall out of that, and both shape the
design:

**2.1 The video and the link card are mutually exclusive.**
One `embed` field means a post cannot carry both. `recordWithMedia` does not
rescue it — that is a quote-post plus media, not a card. ProPublica's own
solution, visible in their thread, is a **two-post thread**: post 1 is the video
with a bare shortlink in the text, post 2 carries the link card. We should copy
that shape (§ 5).

**2.2 Our OG card is advisory, not guaranteed.**
An external card's `thumb` is a **blob in the poster's repo, snapshotted when
the post is composed** — not a live fetch of our `og:image`. Bluesky's own
composer does fetch and upload it; third-party clients vary. So the satori card
at `apps/public/src/lib/og/cards.tsx` is worth improving on its own merits, but
it is not a thing we control at read time.

## 3. The tension to design against

**An audiogram that plays the whole prompt and asks nothing is anti-product.**

Our funnel needs the click-through. The capture page is where someone records a
reply, and `specs/prompt-reach-analytics.md` counts views from a client beacon
that a Bluesky-native video never fires. A perfect inline player produces high
reach, zero replies, and a dashboard that reports the prompt flopped.

So the video is a **trailer, not a player**. Concretely:

- It ends on a call-to-action frame, not on silence.
- The link is in the post text as a rich-text facet, since there is no card to
  carry it.
- We accept that reach on a video post is not measurable by the beacon, and say
  so rather than letting the reach panel imply the prompt was ignored. This is a
  known gap, listed in § 8.

At a 90-second cap the whole prompt fits comfortably inside Bluesky's ~3-minute
video ceiling with room for the outro, so "trailer" is about the *ending*, not
about truncating the question. A prompt is a question; playing all of it is
correct.

## 4. What it looks like: one dot

**One circle, not two.** The site's two-dot metaphor is listen → reply. A
Bluesky video has no reply affordance, so rendering both dots would promise an
interaction the frame cannot deliver.

The composition:

- A single filled **listen dot**, centered — the same mark `DotMark` renders and
  `AudioDot` uses on the public page.
- Audio-reactive ripple driven by `embed.waveform`, the way `HairlineRipple`
  drives it live. Peaks arrive 0–100 and every client normalizes to 0–1; the
  renderer does the same, so the motion in the video and the motion on the page
  come from one source.
- Brand ground, type and color from `packages/ui/src/config/brand.ts` —
  the same constants the OG card composes from, so the video and the card read
  as one system rather than two takes on it.
- The creator's `@handle` and the prompt title, set in the editorial voice the
  public page uses.
- **Burned-in captions**, tracking the audio (§ 6.2).
- A final ~3-second **outro frame**: the second dot finally appears, empty and
  waiting, with `voxpop.audio/@handle/id`. This is where the two-dot metaphor
  pays off — the reply dot is the invitation, and the viewer has to leave the
  video to fill it.

That outro frame and the OG card are the same artwork. Build one and reuse it.

## 5. The post: a two-post thread

Post 1 — the video, with the link inline in the text as a facet:

```
<prompt title, or the creator's own copy>

Answer with your voice: voxpop.audio/@handle/abc123
```

Post 2 — reply to post 1, carrying `app.bsky.embed.external` so the link card
and its thumbnail appear for anyone who scrolls the thread.

Constraints to respect: 300 graphemes per post, and the link must be a real
facet so it is tappable. The URL shape is `promptPublicUrl()` in
`packages/shared/types/prompt-share.ts` — the one place the canonical link is
built, and now the only place it *can* be built correctly, since prompt authors
carry a hydrated handle.

## 6. Rendering it

### 6.1 Where the encoder runs

The boundary question is already settled, and not by this document.
`docs/features.yaml` records it on the `enrichment.social-video` row:

> Video remains decided app-tier: Antiphony is waveform-only and will never
> render video, so a revival renders from `embed.waveform` rather than
> re-analyzing raw audio.

So upstream is out. That leaves three, and the ranking is not close:

| Option | Verdict |
|---|---|
| **The creator's browser** — canvas + `WebCodecs` + an mp4 muxer | **Recommended.** Zero infra, zero per-render cost, no queue, no cold start. A 90s square frame is a small job. |
| A Cloudflare Worker | No. ffmpeg does not run on workerd, and a wasm encoder will not fit the CPU/memory budget for 90 seconds of video. |
| A container service | The thing we spent a migration deleting. Only if the browser path fails on real devices. |

Client-side rendering also fits the vibe limit: the feature costs nothing when
nobody uses it, and the only thing it can break is one creator's tab.

**The risk to test first** is codec support, not performance. We need
`VideoEncoder` (h264) *and* `AudioEncoder` (`mp4a.40.2` — Bluesky wants AAC, and
our recordings are typically Opus in WebM, so this is a real transcode rather
than a remux). Chromium is fine; Safari and Firefox need measuring before this
is promised in the UI. Phase 1 exists to answer exactly that.

### 6.2 Captions

`embed.transcript.segments` carries `{ startMs, endMs, text }` per segment —
upstream describes it as "the audio analogue of a WebVTT cue". That is enough to
draw captions on the canvas frame-by-frame with no extra work and no second
transcription. Per CLAUDE.md's boundary rule, we ask Antiphony and consume the
result; we never recompute it.

Burn them into the frame rather than shipping a `captions` file. Bluesky
supports WebVTT on the video record, but **muted autoplay means the captions are
the primary channel** — most viewers read the audiogram before they ever hear
it. Burned-in text is legible in every client, in the feed preview, and in a
screenshot of the post. Attaching WebVTT *as well* is nearly free and should
also happen, for screen readers.

A segment is a stretch of speech, often longer than the two caption lines the
frame holds, so the render cuts each long segment into cues that fit whole
(`chunkCaptions` in `apps/web/src/lib/share-video/timeline.ts`). The cut points
balance the cues' lengths, so no single word is left to flash by on its own,
and prefer the end of a sentence or clause. Each cue gets a share of the
segment's time in proportion to its length. Upstream's segment timing is never
changed, only divided.

Because captions carry the muted video, the dialog waits while Antiphony's
transcribe stage is `pending` (`embed.processing.transcribe`, carried as
`PromptView.transcriptStatus`): the action is disabled with a reason, and the
dialog re-reads the prompt every few seconds until the stage settles. A
`failed` or `skipped` transcript still allows a video without captions, and the
dialog says so.

Alt text comes from the same place: title plus the transcript's flat `text`.

### 6.3 Inputs, all of which already exist

| Input | Source |
|---|---|
| Audio bytes | `embed.url` — already a signed, playable URL |
| Duration | `embed.durationMs` |
| Waveform peaks | `embed.waveform` (0–100) |
| Captions | `embed.transcript.segments` |
| Title, handle | `PromptView.record.title`, `author.handle` |
| Brand tokens | `packages/ui/src/config/brand.ts` |

Nothing new needs to be persisted to render one.

## 7. Phasing

**Phase 0 — the card, on its own merits.** Improve the prompt OG card
(`apps/public/src/lib/og/cards.tsx`) to read as *audio and answerable*:
duration, waveform, reply count, a CTA that says what the click does. This ships
independently, improves every unfurl including ones we never post, and produces
the outro artwork Phase 2 reuses. No new dependencies.

**Phase 1 — a spike, not a feature.** Render one audiogram in a scratch page and
answer the only question that can sink this: does `VideoEncoder` +
`AudioEncoder` produce a Bluesky-acceptable mp4 in Chrome, Safari and Firefox,
and how long does 90 seconds take on a mid-range laptop? Ship nothing. If the
answer is bad, the design falls back to a container service and the cost
calculus changes completely.

> **Passed on Android Chrome (2026-09).** A scratch page (canvas → WebCodecs
> H.264 `avc1.42001f` 720×720 30 fps + AAC `mp4a.40.2` 48 kHz mono → mp4)
> produced a playable mp4 at ~6× real time on the owner's phone. Safari and
> Firefox were not measured, so the shipped action asks the encoders
> (`isConfigSupported`) instead of assuming, and is disabled with a sentence
> where H.264 + AAC is unavailable. There is no Opus fallback.

**Phase 2 — download.** "Download share video" in `SharePromptDialog`. The
creator posts it themselves, by hand. This delivers the whole visual payoff with
**no new OAuth scope, no token handling, and no posting-on-behalf-of**, which is
most of the risk for a small fraction of the value lost.

> **Implemented (2026-09-24).** Author-only (Antiphony's `viewer.isAuthor`,
> carried onto `PromptView.viewerIsAuthor`). Captions come from
> `PromptView.transcriptSegments` (upstream `embed.transcript.segments`, now
> carried through the adapter) and motion from `record.waveformPeaks`, with
> decoded-audio RMS as the fallback when no waveform exists. Mediabunny is the
> muxer, loaded by dynamic import on the first render. Prompts over the 90 s
> cap get a caution, and anything past `SOCIAL_VIDEO_MAX_SECONDS_UNVERIFIED`
> (`apps/web/src/lib/share-video/timeline.ts`, an unverified assumption about
> Bluesky's ceiling) is refused with an explanation. The audio comes from the
> BFF (`GET /api/v1/prompts/{postId}/audio`, author-only), which fetches it from
> Antiphony server-side — see § 8 for why not from the browser.

**Phase 3 — post it for them.** One-click "Share to Bluesky", composing the
two-post thread. The session plumbing is closer than it looks: long-lived DPoP
sessions are already persisted in `atproto_oauth_sessions` and deliberately
exempted from the TTL sweep (`apps/vox-pop-api/src/lib/ttl-sweep.ts`). The gap
is scope — `apps/web/src/lib/atproto/client.ts` requests bare `atproto`, which
grants no repo writes. Posting needs a post-creation scope plus a blob scope,
and **that means re-consent for every already-connected user**. The re-consent
is the real cost here, not the code.

## 8. Known gaps, stated rather than discovered later

- **Reach goes blind on video posts.** A Bluesky-native video fires no beacon,
  so `specs/prompt-reach-analytics.md`'s view count does not see the audience
  that mattered most. Phase 4 of that spec (unfurls) is related but does not
  cover it. Whatever the panel says about a prompt distributed this way, it must
  not imply the prompt was ignored.
- **Bluesky's video limits are unverified here.** Size, duration and a per-account
  daily upload quota all apply, and uploads route through the video service with
  service auth. Check the current numbers against Bluesky's docs before Phase 2
  hardens; this document should not be the source of truth for them.
- **Org-owned prompts.** The share URL composes the creator's handle, not the
  org slug. Not broken — `GET /api/v1/resolve/:handle` matches both — but the
  attribution is arguably wrong, and a branded org audiogram makes that more
  visible. Revisit with `specs/organizations.md`.
- **The audio comes through the BFF, not from Antiphony.** The render has to
  *read* the prompt's audio to decode it, and `embed.url` is Antiphony's audio
  proxy (`GET /api/v1/audio?url=blobs/…`), which mounts **no CORS middleware,
  deliberately**: it serves `<audio src>` playback, and its own tests pin the
  absence of CORS headers. Rather than ask Antiphony to loosen that, the BFF
  serves the bytes: `GET /api/v1/prompts/{postId}/audio`
  (`apps/vox-pop-api/src/adapters/inbound/rest/prompts.ts`). It is
  bearer-authenticated and author-only (`checkPromptOwnership`, Antiphony's
  `viewer.isAuthor`); it takes **only the prompt id** — no URL, no blob path —
  and lifts the blob reference out of that prompt's own `embed.url`. It then
  calls its own configured Antiphony base (never the host in the embed URL)
  with the same credentials as every other BFF→Antiphony call: the service
  token, the signed app-DID service-auth header, and the viewer as the acting
  actor (`fetchAntiphonyAudio` in `apps/vox-pop-api/src/lib/antiphony-client.ts`).
  Streamed back with the upstream `audio/*` type, `Cache-Control: private,
  no-store`, a 25 MB cap and the `standard` rate limit. The browser fetches it
  through `authenticatedApi.getBlob` (`packages/bff-client/authenticated-client.ts`).
  Cost: each render moves the audio through the Worker once — at most a few MB
  for a 90 s prompt.
- **Legacy over-length prompts.** The 90s cap applies at capture time, so
  prompts recorded before it can exceed Bluesky's video ceiling. The share
  affordance has to explain itself on those rather than fail.

## 9. What this deliberately does not do

- **No reply videos.** § 1.
- **No transcription.** Antiphony's service produces the transcript; we read it.
- **No upstream work.** Antiphony stays waveform-only by the decision recorded
  on the features row.
- **No new paid gate.** Nothing here spends per unit once the render is
  client-side, and `docs/feature-gates.md` is clear that a gate with no bill
  behind it is the argument that killed `prompts.live-limit`. If Phase 1 forces
  a server-side encoder, that changes and the gate question reopens with it.

## 10. When this ships

The `enrichment.social-video` row in `docs/features.yaml` is off
`status: removed` and now `shipped` — the audio gap in § 8 closed with the BFF
route rather than an upstream change. `apps/public` still needs its marketing copy re-checked once it
ships — the claim was deliberately dropped in #919/#920, so re-adding it is a
product decision, not a docs update.
