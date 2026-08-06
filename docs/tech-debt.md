---
status: active
last_validated: 2026-08-05
---

# Tech Debt and Architecture Drift

Living registry of code-theory drift, deferred migrations, and open design
questions. **This is the single source of truth for "what's left."** Update it
when items are resolved or newly discovered.

**Resolved items live in
[`docs/archive/tech-debt-resolved-2026H1.md`](archive/tech-debt-resolved-2026H1.md)**,
which carries an item-number index (#1, #3–#15, Drift #2/#4/#5/#6) so code
comments citing them still land somewhere useful. This file holds **only open
work**. Move things out when they close — the registry stopped being readable
once it hit 1,650 lines, 85% of which was archaeology, and drifted back toward
that the moment a batch of closes was left in place.

## Triage tags

- **`[issue]`** — actionable backlog; a candidate for a tracked issue.
- **`[doc-only]`** — a recorded decision, an open design question, or a deferral
  gated on a product trigger ("when billing lands", "first request for
  cross-device merge"). Stays in this doc; do **not** open an issue until its
  trigger fires.

---

## What's open

Eight rows, all verified against prod or source on 2026-08-05. The closed items
that used to sit alongside them were moved to the archive in the same pass — see
[§ Moved out 2026-08-05](archive/tech-debt-resolved-2026H1.md#-moved-out-2026-08-05)
if you're looking for one that used to be here.

| # | Item | State | What it actually needs |
|---|------|-------|------------------------|
| — | Per-prompt/profile **OG images** are gone | Regression, found 2026-08-02 | A Workers-compatible renderer (satori + resvg-wasm); `next/og` cannot run here. See § OG images |
| — | **Data export** promised in the privacy policy, doesn't exist | Compliance-shaped; bulk export in progress | Transcode+name on download, then bulk export (audio-only, decided), then restore the copy; see § Data export |
| — | `ListenDot` / `ReplyDot` duplicate playback + disagree on `DotMark` | Found 2026-07-28; **re-verified still open 2026-08-05** | Fold `ReplyDot`'s review preview into `ListenDot`; see § Dot convergence |
| — | Dot playback has no seek, speed, or elapsed time | Direction decided, not scheduled | The rotary "DJ pad"; 1–2 days on its own. See § Dot playback |
| — | Org-scoped prompts return viewer-scoped/empty content | Blocked upstream; **re-verified still blocked 2026-08-05** | `?orgId=` filter on `GET /posts` in `bbthorson/antiphony`, then write the facet; see § Org-scoped prompts |
| **Drift #1** | `functions/` outside the adapter layer | ◑ Mostly resolved | Only the live video/org tier-2 code remains as low-pri adapter drift |
| — | AT Proto profile import at signup | Optional | One-time seed from the Bluesky profile (3c publish dropped) |
| — | `[doc-only]` tail | Parked | Named triggers; see § Deferred Migrations / § Deferred Features / § Open Design Questions |

### Where to start

The remainder splits by **what unblocks it**. There are **no open product-owner
decisions** as of 2026-08-05 — the last one (bulk-export scope) was answered
2026-07-28, and reply deletion was dropped 2026-08-05 (see § Recorded decisions).

1. **Unblocked engineering — just do them.** § OG images · § Data export ·
   § Dot convergence. Data export is the one carrying a *published promise the
   product cannot honor*, and its first step (transcode + filename) shares a root
   cause with the telephony rendition dependency — one transcode path serves both.
   OG images is the one where the *stack* is the risk rather than the logic;
   time-box it.
2. **Blocked outside this repo.** § Org-scoped prompts needs an Antiphony change
   first. Nothing to do here until it lands.
3. **Parked by decision — don't start without reopening.** § Dot playback (the
   rotary pad), Drift #1, and everything under *Deferred Migrations* /
   *Deferred Features* / *Open Design Questions*. They're correctly deferred.

> Context for a cold start: the 2026-07-21 session simplified the settings page
> (Bluesky-login / phone-2FA / Call-routing, PR #749) and recorded the channels
> model in `specs/channels.md` + the `settings-channels-simplification` memory.
> The **outbound = share button** decision there is what tipped Prompts → Bluesky
> toward "drop" (§ Recorded decisions).

---
## Per-prompt / profile OG images are gone — `[issue]`

Found 2026-08-02 auditing the Astro migration; **re-verified 2026-08-05** —
`find apps -name 'opengraph-image*'` returns nothing, and no page passes an
`ogImage`, so **no prompt or profile page emits an `og:image` at all.**

**What was lost.** Both surfaces had an `opengraph-image.tsx` — Next
`ImageResponse` (Satori under the hood) handlers rendering a per-prompt /
per-profile card. They were deleted in the Astro migration with no replacement,
because `next/og` cannot run on Cloudflare Workers.

**Two visible consequences:**

- **Shared prompt links unfurl bare.** Every share path — `SharePromptDialog`'s
  canonical link, an SMS invite, a Bluesky post — produces a link card with no
  image. This is the primary distribution surface for a prompt, so it's the
  regression that costs the most per occurrence.
- **oEmbed had to drop `thumbnail_url`.** The field pointed at the deleted route
  and was advertising a URL that 404s to every consumer; `apps/public/src/pages/
  api/oembed.ts:84` now omits it, with the rationale inline. Omitting an optional
  field beats handing out a broken image, but it means embed consumers get no
  preview either.

**The plumbing survived — only the renderer is missing.** `RootLayout.astro`
already accepts an `ogImage` prop and emits the meta tag when set
(`RootLayout.astro:33`, threaded through `PublicShellLayout.astro`). So this is
one new route plus wiring two call sites, not a layout change.

**What it needs.** A Workers-compatible renderer: **satori** (JSX → SVG, the same
engine `next/og` wraps, and it runs anywhere) plus **resvg-wasm** (SVG → PNG,
since Workers has no native rasterizer). Both are WASM-friendly and this is the
standard Astro-on-Workers recipe. Two things to watch, because they're where this
kind of work actually goes wrong:

- **Font loading.** Satori needs the font as an `ArrayBuffer` — no system fonts,
  no `fontconfig`. Subset and embed the display face rather than fetching it at
  request time.
- **Worker bundle size and cold start.** `resvg-wasm` is a real WASM payload
  against the Workers size limit; check it fits *before* building the card
  design. Cache aggressively — a prompt card changes only when its title does.

**Time-box it.** Unlike the rest of the open list, the risk here is the stack, not
the logic. If satori + resvg doesn't come up inside the box, a static branded
fallback card (one image for every prompt) restores unfurling at a fraction of the
cost and can ship while the dynamic version is figured out.

---

## Architecture Drift (Code ≠ Theory)

### 1. Direct Firebase imports in `functions/` outside the adapter layer (blocked) — `[issue]`

**Scope:** `functions/`-only. The architecturally load-bearing layers are clean
and stay clean — `packages/shared` is Firebase-free, and the BFF keeps all
Firebase wiring in `adapters/outbound/firebase/`.

**The dead half was DELETED 2026-07-21** — the reply/prompt trigger cluster +
`waveformService.ts` + `voiceIsolationService.ts` + `aiService.ts` are gone (1,843
lines, 6 fns undeployed). What remains as genuine adapter-drift is only the **live**
`functions/` surface:

**Files (remaining after the deletion):** `functions/src/utils/storage.ts`,
`functions/src/triggers/organizations.ts` (`onOrgMembershipChanged` — orgs still
written), `functions/src/services/replyEnrichmentDualWrite.ts` + `videoService.ts`,
`functions/src/callable/generateVideo.ts` (all three the live app-tier video path).
(`functions/src/admin.ts` is the legitimate Admin SDK init — expected, not drift.)

**Drift:** direct Firebase imports / external-API coupling that should sit behind
outbound adapter interfaces. **Blocked** on service-to-service DI; `functions/`
was never adapter-ized. Lowest priority of the open drift items — closed-source
tier-2 surface, not on the open-core boundary. Now mostly the video path, which is
**decided app-tier** (see [§ #8b in the archive](archive/tech-debt-resolved-2026H1.md#8b--enhancement-rewiring-video--waveform--resolved-2026-07-21)) and staying — so this is ordinary low-priority
adapter cleanup, no longer entangled with any product decision.

> **The dead-code half is done (2026-07-21).** The reply/prompt trigger cluster that
> fired on the now-unwritten `replies/`/`prompts/` collections was deleted +
> undeployed (evidence in [§ #8b in the archive](archive/tech-debt-resolved-2026H1.md#8b--enhancement-rewiring-video--waveform--resolved-2026-07-21)). What legitimately remains as *drift to refactor*
> (vs. delete) is only the still-live surface: `utils/storage.ts`, the video path
> (`videoService.ts` + `generateVideo.ts` — decided app-tier and staying, [§ #8b in the archive](archive/tech-debt-resolved-2026H1.md#8b--enhancement-rewiring-video--waveform--resolved-2026-07-21)), and
> `triggers/organizations.ts` (orgs still written). All low-priority adapter cleanup,
> none of it blocked on anything.

---

## Deferred Migrations

### People enrichment split — `[doc-only]`

**Spec:** `specs/archive/people-enrichment-split.md`. Design complete; the
storage + per-target notes/merge routes shipped on the BFF at
`/api/v1/people/*` (2026-07-25). What is still deferred is the *cross-device*
half: bulk list/delta pull and the hashed discovery directory.

**Trigger:** first request for cross-device person-identity merging, or "mark @bob
and +1234 as the same person."

### Mobile CRM/`people` + phone-OTP sharing — superseded by the rebuild — `[doc-only]`

The Expo app (`apps/mobile`) was removed 2026-06, so the entries formerly here no
longer point at code that exists. Both are subsumed by the greenfield rebuild
([`specs/future/mobile-app.md`](../specs/future/mobile-app.md) § 3, § 5, § 7),
which owns contacts/CRM via an op-sqlite local mirror synced against the BFF's
`/api/v1/people/*` and designs auth fresh rather than sharing web components.

**One carry-over for when the rebuild starts:** lift the pure `formatPhone` /
`formatPhoneDisplay` helpers (`apps/web/src/lib/phone-format.ts`) into a
`packages/*` module so web and a future native client can share them — the only
realistically shareable auth piece.

---

## Deferred Features

### Data export — promised in the privacy policy, doesn't exist — `[issue]`

Raised 2026-07-28 during the `apps/marketing` copy audit. **Two separable
problems: a compliance-shaped gap (no bulk export) and a workflow-shaped one
(the per-reply download is raw browser output).** The marketing copy is being
scoped down to what's true in that same pass — this entry tracks the *product*
work, not the copy.

**Nothing exports.** There is no export UI in `SettingsForm.tsx` (it has account
deletion at :856 and nothing else of this shape) and no export route on the BFF.
Bulk export is reportedly in progress (Brad, 2026-07-28); this entry is here so
the promise/implementation gap is recorded rather than rediscovered.

Four surfaces currently claim it, and they are not equally severe:

- **`apps/marketing/src/app/privacy/page.tsx`** — *"You can download your data
  through the dashboard."* This is the one that matters: a data-access promise in
  a published privacy policy that the product cannot honor. Being rewritten in
  the copy pass to describe deletion + per-reply download; it should be restored
  to the stronger claim once export ships.
- `landingCopy.ts` FAQ — "download all your audio files and listener data anytime"
- `helpCopy.ts` listener-crm — "export your audio and listener data any time"
- `helpCopy.ts` account-and-billing — "export your data … from Settings"

**The per-reply download works but hands back raw recorder output.**
`ReplyDetailPanel.tsx:193` is a plain `<a download>` pointed at
`enhancedAudioUrl || record.audioUrl` — the stored object, whatever the browser
produced. `use-audio-recorder.ts:40-43` records `audio/webm` and falls back to
`audio/mp4` on Safari, and **nothing transcodes on the serving path** (the only
ffmpeg in the tree is `functions/src/services/videoService.ts`, which renders
waveform videos).

Why that's load-bearing rather than cosmetic: WebM/Opus does not import natively
into Premiere, Pro Tools, or Logic. It's fine in Descript, Audacity, and Reaper.
So "download the reply and drop it into your edit" — which is becoming the
*primary* portability story now that the open-source framing is dropped (Vox Pop
is not open source; see § Positioning below) — is true for roughly half the
market and a conversion chore for the half with pro-podcast budgets. The download
also carries no meaningful filename, since it resolves to a raw storage URL.

**What it needs, in dependency order:**

1. **Transcode + name on download** — serve mp3 or wav with a real filename
   (`show-prompt-replier.mp3`). Contained: it's a new path on a codebase that
   already runs ffmpeg in `functions/`, and it unlocks the strong version of the
   editor hand-off claim. Cheaper than bulk export and worth more to a creator.
2. **Bulk export — DECIDED 2026-08-05 (product owner): audio only.** The scope
   question ("audio only, or audio + the listener CRM — contacts, notes, tags,
   reply history?") is settled in favor of the workflow story: ship the
   recordings, properly named and transcoded. **Listener-CRM export is a
   deliberate later addition, not a drop** — record it here when it's picked up.
   Consequence for (3): the privacy policy can only be restored to a claim about
   *audio* download; the CRM half of "download your data" stays out of the copy
   until the CRM export lands.
3. **Restore the copy** on the four surfaces above once (2) ships — scoped to
   audio, per the decision in (2).

**Positioning context (2026-07-28, product owner):** Vox Pop is **not** open
source — the audio-storage layer was spun out as Antiphony (open source,
`docs.antiphony.dev`), and open-sourcing the Vox Pop apps is a long-term goal,
not a current fact. RSS is not planned for a while. A public API is coming but
the internal API was significantly reworked and the docs need a rewrite. The
marketing site's `/open` page is being **dropped** rather than rewritten, since
its audience is developers who can't be served yet; it comes back when the public
API and its docs exist. This matters here because it's what promotes data
portability from a nice-to-have into the load-bearing no-lock-in story.

### Org-scoped prompts — the `orgId` post facet is never written or queryable — `[issue]`

Raised 2026-07-26 during the BFF audit, while repairing the two org routes that
had been proxying to Antiphony (see below for why they were broken).

> **Re-checked 2026-08-05 (asked whether this had already been done): it has
> not — both blockers stand, unchanged.** `CreateAudioPostRequestSchema`
> (`packages/shared/api-codecs.ts:12`) still has exactly six fields — `text`,
> `title`, `embed`, `reply`, `langs`, `selfLabels` — and no `orgId`; the BFF's
> create-prompt route still documents org attribution as out of scope
> (`prompts.ts:52`); and both org routes still carry their "pending the `orgId`
> post facet" notes (`organizations.ts:87`, `:105`). **One thing that looks like
> progress and isn't:** `CreatePromptRequestSchema` *does* carry
> `orgId: z.string().nullable().optional()` (`api-codecs.ts:107`, "explicit org
> context override"). That's the **app-layer** prompt-create codec — the field is
> accepted at the BFF edge and then goes nowhere, because the platform request it
> is translated into has no slot for it. Don't read it as the facet being wired.

**The intended model** (confirmed with Brad, 2026-07-26): a post is always
authored **by** the individual who recorded it, but may be created **under** an
org the author belongs to, and is then visible to that org's other members — so
relationships can be tracked across the org rather than per-person.

The storage facet for exactly this already exists. `AudioPostRecordSchema`
(`packages/shared/types/audio.ts`) carries `orgId: z.string().nullable().optional()`,
documented as *"Optional org context (facet)"* — a storage-indexed field that is
deliberately **not** part of the public lexicon, alongside `originAppId` and
`authorId`.

**Two things block it, and neither is in this repo's app tier:**

1. **Nothing writes the facet.** `CreateAudioPostRequestSchema` has no `orgId`
   field, and no BFF write path sets one. Every post in existence has an empty
   facet, so even a perfect read would return nothing.
2. **Nothing can query it.** Antiphony's `GET /api/v1/posts` accepts only
   `kind` / `rootAuthor` / `limit` / `cursor` (verified 2026-07-17; the same
   constraint is documented in `replies.ts` for the app-layer reply filters).
   There is no `?orgId=` filter to call, so the read cannot be expressed.

(2) is a change in **`bbthorson/antiphony`** and gates the whole feature. (1) is
a small BFF + codec change that is pointless before (2) lands.

**What ships in the meantime.** Both org routes are served natively and degrade
honestly rather than failing:

- `GET /api/v1/organizations/{orgId}/prompts` — org-membership gate (403 for
  non-members) plus the **viewer's own** prompts. Useful, not org-wide.
- `GET /api/v1/organizations/slug/{slug}/profile` — the org, with `prompts: []`.

Both carry the rationale inline. Widening either is a query change once the
upstream filter exists — the membership gate is already the correct gate for the
wider result, so it does not need revisiting.

**Why this was invisible.** Both routes previously proxied to core-api; when that
was deleted (Stream 4 E2) the proxy was re-pointed at Antiphony along with
everything else — but organizations are a Vox Pop app construct and Antiphony has
no organizations surface at all, so both calls could only fail. Their tests
mocked `proxyGetToAntiphony`, which asserts the path the BFF *sends* and never
that anything serves it. Two real outages hid behind green tests:

- **The dashboard crashed** for any user with an active org. `getPromptsForOrgContext`
  reads without `allowNull`, so `getJson` threw, and the throw reached an
  un-caught `Promise.all` in `apps/web/src/app/(dashboard)/page.tsx`.
- **Every org profile page 404'd silently.** The proxy 404'd, `allowNull` mapped
  that to `null`, and `apps/public`'s `[handle]` page called `notFound()` — a real
  org rendering as "not found", indistinguishable from a bad slug.

Both fixed 2026-07-26. The lesson worth keeping: a mocked proxy client tests the
request, never the contract. Where a route's whole job is to relay, the mock
asserts nothing about whether the other end exists.

### Per-caller voicemail greetings (caller → prompt routing) — `[doc-only]`

Owner-facing feature (Brad, 2026-07-24 — floated, not yet scheduled): assign a
specific prompt to a specific caller number or group, so different callers get
different voicemail greetings — the per-contact-greeting behavior Google Voice
had. **Interpretation A is the decided one:** per-caller *prompt selection*, NOT
a greeting-audio field decoupled from the prompt. (Interpretation B — a distinct
greeting overlaid on one shared box — was considered and rejected: A files the
reply under the chosen prompt and reuses the whole model.)

**Why it's cheap:** the greeting a caller hears already *is* the selected
prompt's own audio (`ivr-service.ts` plays `routing.default.audioUrl`). So
"unique greeting" already equals "different prompt" — this is a *routing/
selection* feature, no new greeting media.

**The two real changes (everything else exists):**
- **Resolve the caller's number at the greeting step.** Today `resolveCallerUid`
  runs only at recording-complete; the number is on the inbound webhook, so
  moving the lookup earlier into `handleIncomingCall` is data plumbing, not a new
  capability. Withheld caller-ID (`guest_sip`) can't be personalized → correctly
  falls to the default.
- **A per-caller override map, consulted before the owner default.** Hold it on
  the owner's `user_app_state/{uid}.voicemail` doc (e.g. `callerOverrides:
  Record<E164, postId>`), mirroring the exact single-doc-point-read rationale the
  existing `extensions` map already documents in
  `outbound/firebase/voicemail-routing.ts`. Reuse the `assertOwnedPrompt` guard
  the extension writes use.

**Touch list:** storage map (`voicemail-routing.ts`) · resolution
(`system-voicemail.ts`) · early caller-resolve + override lookup
(`ivr-service.ts:handleIncomingCall`) · write routes (`voicemail-config.ts`) ·
shared schema · settings UI.

**Open decisions before build:** precedence (caller-override > group > default);
whether a personalized caller still sees the DTMF extension menu (probably yes —
the override only changes the default they land on); E.164 normalization must
match what `resolveCallerUid` / `by-phone` use, or overrides silently miss.

**Groups:** short-term a flat `groupId → { members[], postId }` map on the same
doc is simplest and testable now; the coherent long-term home is the **People**
model (`people/{ownerUid}/items/{personUid}` already resolves phone→person) as a
CRM-tag concept, which ties into the people-enrichment work now on the BFF.

**Trigger: FIRED 2026-08-05** — telephony is live end-to-end, verified by real
calls landing as reply posts
([§ Telephony in the archive](archive/tech-debt-resolved-2026H1.md#telephony--deployed-wired-and-verified-by-real-calls---closed-2026-08-05)),
so the "working voicemail path" this refinement sits on top of now exists. It is
still **unscheduled** — floated by Brad 2026-07-24 and never picked up — but it is
no longer *blocked*. Promote it out of `[doc-only]` when it's wanted.

### AT Protocol profile — DROPPED publish-out; optional import-in — `[doc-only]`

**3c (profile *publishing*) is DROPPED (2026-07-21, product owner) — the direction
is reversed.** 3c would have *pushed* our profile out to the user's PDS (write
`NSID.Profile`/`NSID.ActorProfile`). That's unnecessary: **the user authenticates
*with* their AT Protocol identity**, so their PDS profile already exists and is
canonical *there* — mirroring our copy back onto it adds nothing and drags in the
whole DPoP-session-portability problem for no benefit. With prompt publishing also
dropped and reply publishing blocked (below), **nothing publishes to a PDS, by
design.** No code exists to remove (all publishing scaffolding was deleted in
Stream 4 E2).

**The useful direction is the opposite: a one-time profile *import* at sign-up.**
*Optional, not committed — sized here so it isn't rediscovered as a publish task.*
On first sign-in/sign-up, pull the user's existing Bluesky profile
(`displayName`, `avatar`, `description`→bio) and **seed** their empty Vox Pop
profile fields, so onboarding starts pre-filled instead of blank.

- **Net-new + small.** Sign-in today stores only `{ handle, did }`
  (`system-bluesky-identity.ts`); it fetches no profile fields. The import would
  add one `app.bsky.actor.getProfile`-style read against the DID at signup.
- **One-shot seed, NOT sync (decided).** Copy only into *empty* fields, once, at
  account creation. We do **not** keep the two in sync — after signup the Vox Pop
  profile is the user's to edit freely; later Bluesky edits don't propagate.
- **Natural home:** the onboarding / first-sign-in path (near where the user doc is
  created and `setBlueskyIdentity` runs), not settings.
- **No DPoP blocker.** A public profile read doesn't need the write-capable
  DPoP-bound session that publishing did — the crux that stalled 3c doesn't apply.

Reply publishing stays **blocked separately** — deferred until AT Protocol supports
private posts (replies carry private + premium AI fields a public PDS record would
leak; decided 2026-06-22). **3d/3e (publish retry queue, publish-all backfill) are
moot** now that there's no publish path at all.

### Dot playback dropped seek, speed, and elapsed time — `[issue]`

Found 2026-07-28 during a dead-code sweep, by comparing the orphaned
`apps/web/src/components/audio/AudioPlayer.tsx` against the `ListenDot` that
superseded it. **This is a real regression, not an artifact of the dead file** —
it applies to every playback surface shipping today.

`ListenDot` (`packages/embed-ui/src/components/ListenDot.tsx`) is a play/pause
affordance shaped like a dot. It renders a conic-gradient progress sweep, but
that element is `pointer-events-none` — so **there is no seek at all**, by mouse
or keyboard. There is also no playback-speed control and no elapsed/total time
readout. The only interactive element is one play/pause `<button>`.

The player it replaced had all three, plus keyboard-accessible scrubbing:
`role="slider"` with `aria-valuemin`/`valuemax`/`valuenow`/`valuetext`, and
Arrow/Home/End/Space handlers wired to WaveSurfer `skip`/`seekTo`. It also
registered `seekbackward`/`seekforward` MediaSession actions (±15s); `ListenDot`
registers only `play`/`pause`/`seekto`, so hardware media keys can't skip either.

**Why it went unnoticed:** the `DotMark`/`ListenDot` unification (`deffc336`)
was framed as a visual convergence with the public pages, and the transport
features weren't in the diff — the old player stayed in the tree behind a
`next/dynamic` wrapper, so nothing looked deleted. Its last consumer
(`ReplyInteractiveFeed`) was removed 2026-07-17 in #738 and the wrapper +
player were deleted 2026-07-28 as unreachable.

**Impact scales with clip length.** Fine for a 20-second reply; for a multi-minute
voicemail there is no way to skip forward, resume from the middle, or see how long
it runs. Non-sighted and keyboard-only users have no playback control beyond
play/pause.

**Direction decided (Brad, 2026-07-28): build it into the dot, don't restore a
conventional player.** The dot is the product differentiator, so scrubbing should
become a **rotary drag — the dot as a DJ pad** (turntable-style), rather than a
scrub bar bolted alongside it. Not scheduled; recorded so the next session builds
toward it instead of re-adding a transport bar.

**What that implies for implementation.** None of the deleted player's seek code
would have helped, which is why keeping it was rejected: its seeking was
WaveSurfer calls (`ws.skip`/`seekTo`/`setTime`) against a linear horizontal axis,
while `ListenDot` uses a plain `Audio` element where seeking is `currentTime = x`.
A rotary control is different math again — pointer angle via `atan2`, wrap
handling across the 12-o'clock seam, pointer capture so the drag survives leaving
the circle — and belongs in `packages/embed-ui` beside `ListenDot` /
`HairlineRipple` / `CaptureSweep`, whose conic-gradient progress sweep is the
thing being dragged.

**Carry the a11y contract forward, since it's the part that doesn't rebuild
itself.** `role="slider"` is value-based, not geometry-based, so a knob is still a
slider to a screen reader. Reproduce: `aria-valuemin`/`valuemax`/`valuenow`, an
`aria-valuetext` reading `"1:04 of 3:20"`, and a keyboard map (arrows nudge ±5s,
Home/End jump to start/end) so the pad isn't pointer-only. Speed control and the
elapsed/total readout are separate decisions and need no rotary work.

**Small live bug on the same file — fixed 2026-08-05.** `togglePlayback` did
`await audio.play()` with no `.catch()`, called directly from `onClick`, so a
rejected play (autoplay policy, network failure, decode error) became an
unhandled rejection and a dead button. It now catches, keeps the dot idle, and
renders a `role="status"` message below the dot; pressing again retries (the
`aria-label` switches to "Retry playing prompt audio"). `AbortError` — a play
superseded by a newer load — is treated as benign and stays invisible. The
MediaSession `play` handler had the same `void current.play()` hazard and now
only claims `playbackState = 'playing'` once the promise resolves, so the
lockscreen can't advertise a track that never started.

Not the old player's full error state: there's no distinct retry *control*, and
`packages/embed-ui` has no test runner, so this is unit-untested. Both fold into
§ Dot convergence, which is where that package earns a test setup.

### `ListenDot` / `ReplyDot` convergence — `[issue]`

Raised by Brad 2026-07-28 ("they should be extremely similar — they share
components"). Confirmed: the *primitives* are shared correctly, but three real
duplications sit on top.

> **Re-checked 2026-08-05 (asked whether this had already been done): it has
> not — all three duplications are still in the source.** Line-for-line:
> `ReplyDot.tsx` still owns `isPlayingBack` / `audioPlaybackRef` (:175–176) and
> `handlePlayback` (:271–287); `ListenDot` still renders **zero** `DotMark` while
> `ReplyDot` renders its own, so all three of `ListenDot`'s real call sites still
> wrap it by hand (`panels/ReplyDetailPanel.tsx:181`,
> `panels/PerformanceDetailPanel.tsx:223`, `EmbedPrompt.tsx:106`); and
> `packages/embed-ui/package.json` still has **no `test` script**, so the package
> still has nowhere to put the tests items 1–3 and the 2026-08-05 `ListenDot`
> error-path fix all want. What *did* land 2026-08-05 was the unhandled-rejection
> fix on `ListenDot.togglePlayback` (§ Dot playback) — a different file's bug on
> the same component, which is the likely source of the confusion. Note
> `ReplyDot`'s copy of playback has its own version of that same hazard, softer:
> `handlePlayback` does `play().catch(console.error)` (:285), so a failed preview
> logs to the console and silently leaves the button dead rather than throwing.
> Folding it into `ListenDot` fixes it for free; that's item 1's real payoff.

**What's already shared, and working:** both pull `HairlineRipple`,
`useContainerSize`, the `../motion` presets, and `useReducedMotion`.
`HairlineRipple` has a clean dual interface — `ListenDot` drives it with
pre-computed `peaks` + `progress` (playback), `ReplyDot` with a live `analyser`
node (recording). That seam is the pattern working; don't disturb it.

**1. `ReplyDot`'s review phase re-implements `ListenDot`.** It carries its own
`audioPlaybackRef` / `isPlayingBack` / `handlePlayback`
(`ReplyDot.tsx:175–176, 271–287`) — a second play/pause-a-blob-in-a-circle with
no progress indication and no ripple, plus teardown duplicated across
`handleDiscard` and the unmount effect. Counting the now-deleted `AudioPlayer`,
audio playback was implemented **three times** in this repo. The review-phase
control is exactly what `ListenDot` does minus `peaks`; the likely fix is
`ListenDot` growing an optional blob/`audioUrl`-without-peaks mode and `ReplyDot`
rendering it.

**2. Asymmetric `DotMark` ownership.** `ReplyDot` renders its own `DotMark` (14
references); `ListenDot` renders none (0), so callers wrap it manually — 3 of its
4 call sites repeat `<DotMark variant="filled" tone="primary" className="w-40 h-40">`
(`ReplyDetailPanel.tsx:180`, `PerformanceDetailPanel.tsx:222`,
`EmbedPrompt.tsx:92`). `ReplyDot` has a good reason (its review flank buttons must
escape `DotMark`'s `overflow-hidden`), but the result is two sibling components
with opposite contracts and duplicated sizing config at every call site.

**3. Sizing drift.** Both carry "Bug 4" comments from the same sizing pass and
landed on different numbers: `ListenDot` uses 64px icons with an `ml-2`
optical-centering hack for Lucide's `Play` centroid; `ReplyDot` uses 80px buttons
with 36px icons, and its review play button is 64px with `ml-0.5`.

**Prerequisite for any of this:** `w-full` is not a safe way to size these
components — they own their own `DotMark` behind auto-width wrappers, which is
what caused the #4b `CaptureSweep` occlusion. Size with explicit lengths.

**Note on tooling:** none of this is findable by `knip` (see `npm run deadcode`) —
both components are live and imported. Dead-code detection finds *unreachable*
files, not *duplicated logic*.

### Org tier billing reconciliation — `[doc-only]`

> **On hold 2026-07-20 (product owner)** — billing and organizations are both
> parked. Nothing to do here until that changes.

New orgs are created with `tier: 'business'` hardcoded (`packages/hosted/services/organizations.ts`;
schema default also `business`). Deliberate — `business` is the entry-level paid
org tier in the two-track model. But `POST /api/v1/organizations` is ungated and
there is **no Stripe wiring**, so a new org lands at `business` with no
`stripeCustomerId`/`subscriptionStatus` — it *looks* paid but isn't. Org `tier` is
read nowhere that enforces anything today, so current impact is zero.

**When billing lands:** there's no signal distinguishing orgs that actually paid
from orgs that defaulted to `business` at creation. Reconcile then — e.g. treat
`business` without an active `subscriptionStatus` as unpaid, or backfill a
`free`/grandfathered state. Tie to the future `apps/billing/` service and the
org-creation gate in `docs/feature-gates.md`.

### Passkeys — `[doc-only]`

**Spec:** `specs/drafts/auth-passkeys.md` — design re-derived against the
`AuthPort` (passkey sign-in as a `{ method: 'passkey' }` `SignInOptions` variant;
registration as a Settings-scoped helper). No code lands until product asks.

### Upload scanning (ClamAV) — `[doc-only]`

**Spec:** `specs/future/upload-scanning.md`. Recommended approach documented. Not
urgent for beta.

### Embed widget carve-out (Phases 2–4) — `[doc-only]`

**Spec:** `specs/drafts/embed-widget-carve-out.md` — Phase 1 shipped
(`apps/embed/` + `packages/embed-ui/` exist); Phases 2–4 deferred.

### Loading paradigm shift (SWR-style mutations) — `[doc-only]`

The SSR-heavy read paradigm — `(focus)/settings/page.tsx`,
`(dashboard)/dashboard/page.tsx`, `(dashboard)/layout.tsx`, the onboard page, and
the public profile / prompt pages — does an `await serverProxy.*` on every
navigation (cold loads do 1–N round-trips) and a full-layout `router.refresh()` on
every save. Three improvements, deferred — bigger than one PR:

- Replace `router.refresh()` with granular SWR-style mutations on the changed key.
- Move heavy reads (orgs list, user profile) to client-side `useSWR` with a
  server-passed initial hydration value.
- Optimistic updates on form saves with rollback on failure.

**Only worth doing if cold-load latency becomes a measured pain.**

---

## Open Design Questions — `[doc-only]`

Decisions needed before implementation can start. Record the decision here when
made; don't open an issue.

| # | Question | Where it lives |
|---|----------|---------------|
| 1 | **Read-path latency** — Two Firestore reads per record (canonical + enrichment). Worth measuring before optimizing. | `specs/data-separation.md` § 13 |
| 2 | ~~**Identity-merge deployable threshold** — When does `apps/relationships/` earn its own service?~~ **Answered 2026-07-25:** it doesn't. The extracted service was never deployed and folded into the BFF; CRM meets none of the § 5 extraction heuristics. | `specs/data-separation.md` § Where it lives |
| 3 | **Embed widget Phase 2–4** — Snippet generator, OAuth popup, AT Proto sign-in. When do these get prioritized? | `specs/drafts/embed-widget-carve-out.md` |
| 4 | **API gateway** — Programmatic POST access: direct on the BFF or build `apps/api-gateway/`? | `specs/data-separation.md` § 13 |
| 5 | **Partial enrichment failure** — Serve `partial-with-null` or `500` when a tier-2 enrichment read fails? | `specs/data-separation.md` § 13 |
| 6 | **Auth adapter swap mid-session** — Can the adapter change while a session is live? | `specs/auth-architecture.md` § Future Work |
| 7 | **Route consolidation** — Move `/settings` + `/prompts/new` from `(focus)` into `/dashboard/*`? Semantically cleaner, BUT any shift MUST preserve the 2026-06-04 hard auth boundary (heavy Firebase SDK off anonymous routes) — see Recorded decisions. Don't move `/onboard` (pre-auth route). *(2026-07-26: `/prompts/new` now exits into `/?tab=prompts&promptId=…`, so the create flow already terminates inside the dashboard — the seam is only on the way in. Still not a reason to move it; the auth boundary is the whole point of the group.)* | this doc + `docs/README.md` |
| 8 | **Schema distribution + model-ownership enforcement** — How should the canonical data model reach each consumer, and how do we enforce that only the platform authors it? | this doc; `specs/data-separation.md` |

> **#8 detail — shared package vs generated-from-OpenAPI.** The runtime split is
> done (`apps/web` is a pure HTTP client and cannot write canonical data) and
> schema *authorship* is effectively platform-owned — `apps/web` consumes
> `@vox-pop/shared` almost entirely as type-only View imports and never defines
> `*RecordSchema` or the request `api-codecs`. The open decisions are about
> **enforcement** and **distribution channel**, not runtime separation:
>
> - **(a) shared workspace package (today).** Ergonomic, zero overhead, but couples
>   the consumer to the monorepo. Right for in-repo consumers.
> - **(b) published OpenAPI contract.** Consumers generate a client from
>   `openapi.json` — how a third-party app would consume it. The true "completely
>   separate" end-state; cost is a codegen pipeline + loss of View-type ergonomics.
> - **Enforcement gap.** `packages/shared` is a workspace shared by the BFF, web,
>   and functions, so "a client edits the canonical model" is prevented by
>   **convention**, not a wall.
>
> **Leaning (not decided):** keep (a) for in-repo consumers; treat `openapi.json` as
> the versioned contract at the repo boundary; add a `CODEOWNERS`/lint guardrail on
> `packages/shared/types/records.ts` + `api-codecs.ts`. Lock + version the model
> pre-beta. Revisit full generated-client decoupling for `apps/web` only if it
> leaves the monorepo.

### Recorded decisions

- **Reply deletion: DROPPED — archiving is the triage action (2026-08-05, product
  owner).** "We only want to allow for reply archiving for now." The tracked item
  is closed, not deferred: don't re-open it as tech debt, and don't add a Delete
  action to any reply surface. This settles a question the old entry left hanging
  in two halves, and **both halves are now closed the same way**:
  - *Soft delete (app tier)* — widening the status enum past
    `'live' | 'archived'` — is **not** wanted. It was always behaviourally
    identical to Archive, i.e. a second name for a shipped feature.
  - *Real deletion (platform tier)* — destroying the Antiphony post — is **not**
    scheduled. If "purge this recording from my account" is ever asked for (spam
    or abusive voicemail is the plausible trigger), it starts as a lexicon/API
    change in `bbthorson/antiphony`, not here.

  State of the code, which already matches: `apps/web` has no delete action (the
  one that shipped always 400'd and was removed 2026-07-25), and the client status
  union is `'live' | 'archived'` end to end. Two loose threads left deliberately
  untouched — `ReplyRecord.status` in `packages/shared/types/records.ts` still
  *admits* `'deleted'` (nothing writes it), and the unreferenced
  `BulkActionBar.tsx` still carries a dead `onDelete` prop, tracked as dead code
  in the UX audit. Full narrative in the archive.

- **Video: app-tier, permanently — Antiphony is waveform-only (2026-07-21, product
  owner).** Antiphony will **never** produce video; it only ever computes the
  waveform, and turning that waveform into a visualization is an app-tier concern.
  There is no video-vs-platform split question. The existing app-tier implementation
  (`functions/src/services/videoService.ts` + `callable/generateVideo.ts` →
  `generateSocialVideo`, wired from `apps/web` `use-video-generation.ts`) already
  matches this and stays. Optional, non-blocking follow-on: render the visualization
  from `embed.waveform` instead of re-analyzing raw audio with FFmpeg `showwaves`.
  This was the **last open product decision** in the registry; the product-gated tier
  is now empty. See [§ #8b in the archive](archive/tech-debt-resolved-2026H1.md#8b--enhancement-rewiring-video--waveform--resolved-2026-07-21).

- **Prompts → Bluesky publishing: DROPPED (2026-07-21, product owner).** Posting
  prompts to a PDS shipped as the Phase 4c MVP (PR #509) and was deleted in
  Stream 4 (route in F7 A2 pt.2; `profileRecordToLexicon` + `packages/core` in E2).
  It will **not** be rebuilt. Prompt distribution is a per-prompt **share button /
  URL** (the outbound-channel decision from the settings-simplification session —
  see `specs/channels.md` + the `settings-channels-simplification` memory), so a
  PDS *prompt* record adds nothing over sharing the canonical link. Confirmed no
  residual code (`grep publish-prompt` → nothing).
  **The share button this decision leans on now exists** as of 2026-07-26 —
  `SharePromptDialog` ([§ #4b in the archive](archive/tech-debt-resolved-2026H1.md#4b--new-prompt-creation-redesign--resolved-2026-07-26)): canonical link, embed snippet, share video, opened
  from every prompt surface and from the post-publish landing. Outbound
  distribution is done; nothing here is waiting on it.
  **No AT Protocol publishing of any kind is planned** — profile publishing (3c) was dropped the same day (the
  direction reversed to an optional profile *import*, see § Deferred Features), and
  reply publishing stays blocked on private-post support. Nothing writes to a PDS.

- **Keep the `(focus)` route group (2026-06-04).** Investigated whether `(focus)`
  (`/prompts/new`, `/settings`, `/onboard`) hurts navigation performance. It does
  **not**: the persistent `AppLayout` shell stays mounted across dashboard ↔ focus
  nav, and the React Query cache + auth state survive (QueryClient lives at the
  root in `ClientProviders`; the Firebase adapter is a module singleton, so the
  per-group `AuthenticatedProviders` remount doesn't reset auth). The group exists
  deliberately to fix an auth-boundary mismatch (PR #397) and to keep the Firebase
  SDK off anonymous routes. **Verdict: no structural change.**

- **Push notifications work (2026-07-20).** The long-running "#2 — push
  notifications won't enable in the inbox app" investigation is **closed —
  enablement was tested working on `inbox.voxpop.audio`.** Three suspects were
  ruled out along the way (secret binding, `sw.js` serving an empty Firebase
  config, the secret's value — all verified against production build artifacts);
  the surviving origin theory was that service-worker registrations, permission
  grants, and FCM tokens are **all origin-scoped** and don't travel between the
  three domains this backend serves, so moved users needed re-prompting. Consistent
  with it now working. **Don't re-derive the ruled-out suspects** — the full
  elimination record is in the archive.
