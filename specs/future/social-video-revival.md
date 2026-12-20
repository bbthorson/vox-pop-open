---
status: design
last_validated: 2026-12-20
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
> **Reworked 2026-11-13.** A redesigned frame (§ 4), two formats (square 1:1
> and vertical 9:16, 720 px wide), an in-dialog player so the creator can watch
> the result before posting, the device share sheet where the browser can share
> a file, alt text to copy and a WebVTT captions file to download (§ 6.2),
> captions on request for prompts made before transcription was on by default
> (`POST /api/v1/prompts/{postId}/transcribe`), and a frame snapshot harness
> (`apps/web/scripts/share-video-frames.mjs`, see `specs/testing-strategy.md`).
> Still open: a software AAC fallback for browsers without an AAC encoder
> (§ 6.1), and a full encode on a real device since the redesign (§ 8).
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

At a 90-second cap the whole prompt fits comfortably inside Bluesky's video
limits (10 minutes and 300 MB, verified 2026-11-13; § 8) with room for the outro, so "trailer" is about the *ending*, not
about truncating the question. A prompt is a question; playing all of it is
correct.

## 4. What it looks like: one dot

**One listen dot while it plays; the reply dot arrives at the end.** The site's
two-dot metaphor is listen → reply. A Bluesky video has no reply affordance, so
the frame never shows both dots at once: the second one appears only on the end
card, as the invitation.

The composition as built (`apps/web/src/lib/share-video/draw.ts`; geometry in
`layout.ts`):

- **Warm paper, not dark.** The frame is drawn in the editorial register
  (paper ground, warm ink, the coral), the palette of the public prompt page
  the link opens. The OG prompt card moved to the same register in the same
  change (2026-12-10), so the unfurl, the video and the page read as one
  surface. Dark blended into the dark UIs of the vertical apps; paper stands
  out in them.
- A header: `@handle asks`, and the Vox Pop **lockup** — the app tile
  (`favicon.svg`) beside the Arvo wordmark, as the site header sets them. It
  replaced a small grey `• voxpop` that was unreadable at feed width.
- **The question as the headline.** The prompt title is set in the editorial
  face as large as its length allows (an adaptive title), because it is what
  frame 0, the poster every network shows before anything plays, leads with.
- A single filled **listen dot** holding the avatar — or, with none, a white
  audio-lines glyph (initials read as a placeholder in the poster frame) —
  pulsing with a lub-dub
  heartbeat plus the audio. Ripples are driven by `embed.waveform`, the way
  `HairlineRipple` drives it live, and are confined to the band between the
  title and the captions so no ring crosses text. Peaks arrive 0–100 and every
  client normalizes to 0–1; the renderer does the same.
- **Burned-in captions as the primary channel**, large and semibold (§ 6.2).
  With no transcript, a **waveform strip** sits in their place, its played part
  in brand red, as the progress indicator. The old time readout is gone.
- Ground, type and color from `editorialTokens` in the design tokens; the OG
  card takes the same values as hex from `packages/ui/src/config/brand.ts`,
  which `brand.test.ts` holds to those tokens.
- A final ~3.5-second **end card**: the listen dot steps aside and the **reply
  dot** arrives, empty and waiting with a mic in it, over **"Reply with your
  voice"**, the prompt link, and the lockup again as the sign-off. The link is the public URL without its scheme
  (`voxpop.audio/@handle/id`); **above 44 characters it falls back to the
  profile form** (`voxpop.audio/@handle`), because a link too small to read
  leads nowhere (`endCardLink` in `timeline.ts`). The tappable, exact link is in
  the post text either way (§ 5). This is where the two-dot metaphor pays off:
  the viewer has to leave the video to fill the dot.

Two formats share the one composition: **square** (1:1) for feed posts, and
**vertical** (9:16, 720×1280) for Reels, TikTok, Shorts and Stories
(`format.ts`). Both are 720 px wide, so type means the same in either.

The end card and the OG card share a vocabulary (filled dot, question, empty ring with a mic), so the video and the card read as one piece of artwork.

## 5. The post: a two-post thread

Post 1 — the video, with the link inline in the text as a facet:

```
<prompt title, or the creator's own copy>

Reply with your voice: voxpop.audio/@handle/abc123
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
`VideoEncoder` (h264) *and* `AudioEncoder` (`mp4a.40.2`). We choose H.264 + AAC in mp4 because it is the one
combination every network takes. It is not because Bluesky needs it: Bluesky also
accepts WebM, and its own web composer falls back to VP9 + Opus when it cannot
make mp4. Instagram, TikTok and X are the reason to keep one common file. Our
recordings are typically Opus in WebM, so this is a real transcode rather than a
remux.

Browser reach, from MDN's compatibility data and codec-selection page (read
2026-11-13): Chrome and Edge (desktop and Android) and Safari have the encoders,
but **Firefox on any platform and any browser on desktop Linux have no AAC
encoder** (Safari needs 26 for `AudioEncoder`), and Firefox Android has no
encoders at all. Those browsers get the action disabled with a sentence today.

> **Open decision, not built:** a software AAC fallback, lazily loaded only when
> the browser cannot encode AAC, via `@mediabunny/aac-encoder` (FFmpeg AAC-LC in
> WASM, about 294 KB gzipped, MPL-2.0 plus LGPL notice for FFmpeg). It was
> researched and would unlock Firefox desktop and Linux Chrome, but it requires
> moving `render.ts` onto Mediabunny's higher-level `CanvasSource` and
> `AudioBufferSource` (a registered custom encoder is only used by those) and a
> rewrite of the probes in `support.ts`. A WebM fallback was rejected: it would
> break Instagram, TikTok and X uploads. Safari 26's native AAC has reported
> bugs that are unconfirmed here.

> **Decided 2026-11-19: the mobile app renders server-side.** apps/mobile has
> no canvas or WebCodecs, so the browser path above cannot be ported; rather
> than build a second on-device encoder in React Native, the phone will ask the
> server for the mp4. Nothing is built yet. What the decision commits to, and
> leaves open:
>
> - **Where it runs is the open question.** The table above still holds: not a
>   Worker (no ffmpeg on workerd), and not upstream (Antiphony stays
>   waveform-only). That leaves a container-backed renderer, the row the table
>   ranks last, now chosen for mobile rather than as a fallback.
> - **One frame, two renderers is the risk.** The drawing code in
>   `apps/web/src/lib/share-video/draw.ts` and the cue timing in
>   `packages/shared/utils/captions.ts` must drive the server render too, or the
>   phone and the browser make different videos of the same prompt. The frame
>   snapshot harness is how to check they agree.
> - **§ 9's gate question reopens.** A server render spends per unit, which the
>   client-side path deliberately did not.
> - **Web keeps rendering in the browser** unless the server path proves cheaper
>   to keep than two renderers.

### 6.2 Captions

`embed.transcript.segments` carries `{ startMs, endMs, text }` per segment —
upstream describes it as "the audio analogue of a WebVTT cue". That is enough to
draw captions on the canvas frame-by-frame with no extra work and no second
transcription. Per CLAUDE.md's boundary rule, we ask Antiphony and consume the
result; we never recompute it.

Burn them into the frame as well as offering a `captions` file. Bluesky
supports WebVTT on the video record, but **muted autoplay means the captions are
the primary channel** — most viewers read the audiogram before they ever hear
it. Burned-in text is legible in every client, in the feed preview, and in a
screenshot of the post. The dialog also offers the WebVTT file to download
(`segmentsToWebVtt` in `share-text.ts`) for screen readers; Bluesky takes up to
20 WebVTT files of 20,000 bytes each (verified 2026-11-13), and
`WEBVTT_MAX_BYTES` plus a test on a dense 90 s transcript keep ours under it.

A segment is a stretch of speech, often longer than the two caption lines the
frame holds, so the render cuts each long segment into cues that fit whole
(`chunkCaptions` in `packages/shared/utils/captions.ts`, shared with the public page). The cut points
balance the cues' lengths, so no single word is left to flash by on its own,
and prefer the end of a sentence or clause. Each cue gets a share of the
segment's time in proportion to its length. Upstream's segment timing is never
changed, only divided.

Because captions carry the muted video, the dialog waits while Antiphony's
transcribe stage is `pending` (`embed.processing.transcribe`, carried as
`PromptView.transcriptStatus`): the action is disabled with a reason, and the
dialog re-reads the prompt every few seconds until the stage settles. The
wait times out (`TRANSCRIPT_WAIT_TIMEOUT_MS`, two minutes) and can be skipped, so
a stuck stage never locks a creator out of their own video. A `failed` or
`skipped` transcript still allows a video without captions, and the dialog says
so.

**Captions for an older prompt.** Prompts made before transcription was on by
default have no transcript. The dialog's "Add captions" calls
`POST /api/v1/prompts/{postId}/transcribe`, which asks Antiphony to transcribe
the existing post (transcribe stage only, so the audio that already plays is not
trimmed or changed), then waits on the same pending path as a new prompt.

**Alt text** comes from the same place: title plus the transcript's flat `text`,
offered as a copy button (`shareVideoAltText`; 2000 characters, Bluesky's app
limit, verified 2026-11-13).

### 6.3 Inputs, all of which already exist

| Input | Source |
|---|---|
| Audio bytes | The BFF's author-only `GET /api/v1/prompts/{postId}/audio` (§ 8); `embed.url` itself is not readable cross-origin |
| Duration | `embed.durationMs` |
| Waveform peaks | `embed.waveform` (0–100) |
| Captions | `embed.transcript.segments` |
| Title, handle | `PromptView.record.title`, `author.handle` |
| Brand tokens | `packages/ui/src/config/brand.ts` |

Nothing new needs to be persisted to render one. The file stays small on
purpose: Bluesky's web composer re-encodes files of 25 MB or more, which would
soften the burned-in captions, so the video bitrates (1.5 Mbps square, 1.8 Mbps
vertical, plus 96 kbps AAC) keep a 90 s prompt with its end card near 19 MB and
22 MB (`format.ts`, pinned by `format.test.ts`).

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
> cap get a caution, and anything past `SHARE_VIDEO_MAX_SECONDS`
> (`apps/web/src/lib/share-video/timeline.ts`, 180 s, YouTube Shorts' ceiling;
> see § 8) is refused with an explanation. The audio comes from the
> BFF (`GET /api/v1/prompts/{postId}/audio`, author-only), which fetches it from
> Antiphony server-side — see § 8 for why not from the browser. This is the
> first cut; the 2026-11-13 rework is described at the top.

**Phase 3 — post it for them.** Designed in full in
[`bluesky-posting.md`](bluesky-posting.md) (2026-12-20), which supersedes the
rest of this paragraph. One-click "Share to Bluesky", composing the
two-post thread. The session plumbing has gone backwards: since 2026-11-22
sign-in runs `@bbthorson/atproto-cf-auth` in identity mode
(`apps/web/src/lib/atproto/auth.ts`), which revokes the OAuth tokens once the DID
is proved, and `atproto_oauth_sessions` is gone (migration 0019). Posting would need
the library's session mode (it keeps and refreshes sessions) for the users who
opt in. The other gap is scope — sign-in requests bare `atproto`, which grants
no repo writes. Posting needs a post-creation scope plus a blob scope,
and **that means re-consent for every already-connected user**. The re-consent
is the real cost here, not the code.

## 8. Known gaps, stated rather than discovered later

- **Reach goes blind on video posts.** A Bluesky-native video fires no beacon,
  so `specs/prompt-reach-analytics.md`'s view count does not see the audience
  that mattered most. Phase 4 of that spec (unfurls) is related but does not
  cover it. Whatever the panel says about a prompt distributed this way, it must
  not imply the prompt was ignored.
- **Network limits: Bluesky verified, the rest not.** Read 2026-11-13 from
  Bluesky's lexicon and app constants: video up to **10 minutes and 300 MB**
  (the lexicon's `maxSize` is 300,000,000); its web composer re-encodes files of
  25 MB or more; alt text up to 2000 characters in the app (the lexicon sets
  none); WebVTT files up to 20,000 bytes. A per-account daily quota also applies
  (25 videos / 10 GB at launch, from Bluesky's September 2024 post, which said
  it might change; the live values come from `app.bsky.video.getUploadLimits`).
  `SHARE_VIDEO_MAX_SECONDS = 180` is kept because it is YouTube Shorts' ceiling,
  the tightest limit that could be checked (from Google's help page, seen via a
  search snippet and not fetched). **Instagram, TikTok, X and Threads figures
  were not confirmed from primary sources**; secondary sources conflict, so do
  not read any number for them from this document. Re-read the networks before
  relying on a figure.
- **No full encode since the redesign.** The frame snapshot harness checks the
  drawing, but no complete encode (video + AAC audio → mp4) has been run on a
  real device since the 2026-11-13 redesign. The vertical format sits exactly at
  H.264 level 3.1's limit (3,600 macroblocks per frame, 108,000 per second at
  30 fps), so any change to its size or frame rate moves it to level 3.2 and
  needs the probe and codec string rechecked.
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
  prompts recorded before it can exceed what a social network will take. The
  share affordance has to explain itself on those rather than fail.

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
