# Signed URL Migration Plan

> **Status: ✅ Complete (2026-05-28).** All four steps shipped:
> - Step A — apps/web uploads via core-api (path-based, token-free) — PR #497
> - Step B — token-revocation script + run against existing audio — PR #500
> - Step C — RSS enclosure proxy wrap — PR #499
> - Step D — `storage.rules` lockdown (`allow read: if false` on `prompts/**` + `replies/**`) — PR #501
>
> Bucket IAM was already private (2026-05-26 audit); uniform bucket-level access enabled in the same pass to close the object-ACL vector. All audio playback now routes through the core-api audio proxy, which mints short-lived signed URLs via the Admin SDK. Direct `firebasestorage.googleapis.com` access returns 403; tokenized URLs are revoked. Avatar bucket reads stay public (`allow read: if true` on `avatars/**`) — not in this migration's scope.
>
> The plan content below is preserved for historical reference / runbook value if the lockdown ever needs to be undone or re-applied.

## Problem

All audio files in Firebase Storage (prompts, replies) are world-readable via direct URLs. This means:
- Archived/deleted prompts remain accessible if someone has the URL
- No ability to make content private or time-limited
- No access logging on who downloads audio

## Goal

Replace public Storage rules with Signed URLs generated server-side, enabling:
- Time-limited access (e.g., 1-hour expiry)
- Private/archived content that stops being accessible
- Future: per-user access control, download tracking

## Findings (2026-05-26) — the lockdown is more involved than "flip the rules"

While implementing Phase 2 step 1 (routing all playback through the proxy,
PRs #491/#492), two discoveries reframed the remaining work. **Both must be
resolved before the Phase 2 rules flip actually secures anything.**

### Finding 1 — stored audio URLs are bearer-capability tokens

`apps/web`'s audio upload (`apps/web/src/lib/storage-client.ts`) uploads via
the Firebase **client SDK** (`uploadBytes`) and then calls `getDownloadURL()`.
That returns a tokenized URL:

```
https://firebasestorage.googleapis.com/v0/b/{bucket}/o/{path}?alt=media&token={downloadToken}
```

The `token` is a **bearer capability** — anyone holding the URL can read the
object regardless of `storage.rules`. The token bypasses rules entirely. So
the naive Phase 2 ("set `allow read: if false`") gives a *false sense of
security*:

- ✅ Blocks un-tokenized access to `firebasestorage.googleapis.com/...`
- ❌ Every existing `audioUrl` in Firestore (tokenized) keeps working publicly
  — the token still grants read access after the rules flip.
- ❓ Uploads via core-api (`uploadFile`) return `storage.googleapis.com/{bucket}/{path}`
  GCS-direct URLs. Those are governed by **bucket IAM**, not `storage.rules`.
  If the bucket has a public `allUsers:objectViewer` binding, they bypass
  rules too — and verifying/removing that binding is a gcloud/console op,
  not a code change.

A genuine lockdown therefore requires: (a) stop minting download tokens on
upload, (b) migrate existing tokenized URLs in records to path-only form,
(c) flip `storage.rules`, (d) verify no public bucket IAM binding.

### Finding 2 — apps/web reaches into Firebase Storage directly (decoupling violation)

`apps/web` is supposed to be a pure HTTP client of core-api post-Phase-4a
(per `specs/decoupling-migration.md`). But two upload paths still use the
Firebase client SDK directly:

- Dashboard prompt-create (`use-prompt-creation.ts` → `uploadAudio`)
- On-site public reply (`PublicPrompt.tsx` → `uploadAudio`)

Meanwhile mobile + embed already upload through core-api endpoints
(`POST /api/v1/audio/upload` authenticated, `POST /api/v1/audio/upload-pending`
anonymous) — neither of which mints a download token (core-api's
`uploadFile` returns path-based `storage.googleapis.com` URLs).

**The two findings collapse into one fix.** Routing apps/web's uploads
through core-api (the way mobile/embed already do):

1. Removes the `firebase/storage` dependency from apps/web — closes the
   decoupling violation.
2. Eliminates the bearer-token problem for all *new* content — core-api
   uploads are path-based, no token minted.

It does NOT fix existing tokenized URLs already in Firestore — those still
need a migration (Finding 1b).

## Revised plan

Supersedes the original Phase 2/3 below (kept for historical context). New
ordering:

### Step A — route apps/web uploads through core-api (code-only, no infra)

- Replace `apps/web/src/lib/storage-client.ts`'s `uploadAudio` (Firebase
  client SDK) with a core-api call:
  - Dashboard prompt-create → `POST /api/v1/audio/upload` (authenticated,
    same endpoint mobile uses).
  - On-site public reply → `POST /api/v1/audio/upload-pending` (anonymous,
    same as embed) OR `/audio/upload` if the user is authed. Reconcile with
    the existing pending-upload flow.
- Drop the `firebase/storage` import from apps/web's audio path. (Avatars
  still use it via `SettingsForm.tsx` — that's a separate surface, out of
  scope for the audio migration.)
- Result: new audio = path-based URLs, no token. apps/web no longer knows
  how Firebase Storage works for audio.
- Risk: low. The endpoints already exist + are exercised by mobile/embed.
  Main consideration is upload latency/size (audio transits to core-api
  rather than browser→Firebase direct) — measure before/after.

### Step B — migrate existing tokenized URLs (one-shot script)

- `scripts/migrate-audio-urls-to-path-form.ts`: for each prompt/reply with
  a tokenized `firebasestorage.googleapis.com?token=` audioUrl, rewrite to
  the path-based `storage.googleapis.com` form (the object path is
  extractable — `StorageService.extractObjectPath` already handles both).
- Optionally revoke the download tokens (Firebase Admin
  `file.setMetadata({ metadata: { firebaseStorageDownloadTokens: '' }})`)
  so the old URLs stop working even before the rules flip.
- `--dry-run` required. The proxy already reads both URL formats, so
  playback is unaffected during/after the migration.

### Step C — RSS enclosure proxy wrap (ships + deploys BEFORE the lockdown)

- `apps/web/src/app/(public)/feeds/[handle]/rss/route.ts` — wrap the
  enclosure URL through the audio proxy (`getAudioProxyUrl`) so podcast
  clients get a stable proxy URL that 302s to a fresh signed URL per fetch.
  `getAudioProxyUrl` yields an absolute URL in prod (the core-api origin
  from `NEXT_PUBLIC_CORE_API_BASE_URL`) — required for external clients.
- **Podcast-client caveat:** most major clients (Apple Podcasts, Overcast,
  Spotify) follow 302 for enclosures; some niche clients may not. The
  signed URL has a 1-hour expiry, but the *enclosure* URL (the proxy URL)
  is stable — clients re-fetch it and get a fresh signed URL each time.
  Acceptable for beta; revisit if a client-compat complaint surfaces.
- Must be LIVE before the lockdown event (Step B + D): once tokens are
  revoked + rules flip, the raw `firebasestorage.googleapis.com?token=`
  enclosure URL would 403. Shipping C first (with the negligible 302 hop)
  de-risks the lockdown rather than bundling RSS into it.

### Step D — lock down storage.rules (rules flip only — IAM/ACL already private)

**Bucket-access investigation (2026-05-26) — Step D is simpler than the
original draft assumed.** Checked the live bucket
(`vox-pop-simple.firebasestorage.app`):

- **IAM policy:** no `allUsers` / `allAuthenticatedUsers` binding. Only
  project-team roles (`legacyBucketOwner` → editors/owners,
  `legacyBucketReader` → viewers). So the `storage.googleapis.com`
  GCS-direct path is already private — **no IAM op needed.**
- **Object ACLs:** the bucket *was* on fine-grained ACLs
  (`uniform_bucket_level_access = False`), so object ACLs were live. But a
  sampled `replies/.../*.webm` object's ACL had only project-team +
  Firebase service-agent entities — **no public ACL.** The upload code
  never sets `publicRead`.
- **Hardening applied:** enabled **uniform bucket-level access**
  (`gcloud storage buckets update gs://... --uniform-bucket-level-access`)
  so object ACLs are ignored entirely and access defers to IAM (private).
  Permanently closes the object-ACL vector. Safe because all playback goes
  through the proxy's signed URLs (GCS-signature-validated, IAM/ACL/rules-
  independent) and dev access is preserved via the IAM project roles.

So the only remaining public-read vector is `storage.rules`:

- `storage.rules`: `prompts/**` + `replies/**` → `allow read: if false`
  (all reads go through signed URLs from the proxy; no legitimate
  Firebase-rules-governed read path remains). **Avatars stay
  `allow read: if true`** — not part of the audio migration.
- That's it — no gcloud IAM op, no ACL migration. The download-token
  vector is closed by Step A (no new tokens) + Step B (revoke existing).
- Deploy + smoke test: playback still works (via proxy), direct
  `firebasestorage.googleapis.com` access (tokenless) returns 403.

### Sequencing + risk

Corrected ordering (the original "Step C + D ship together" missed that
the RSS wrap must precede the lockdown, and that the token-revocation +
rules-flip are the actual lockdown event):

1. **Step A** (PR #497, merged) — apps/web uploads via core-api. New
   content is token-free.
2. **Step C** (RSS wrap) — ships + deploys FIRST. After it's live,
   podcast clients fetch the proxy URL, so the lockdown won't break RSS.
3. **The lockdown event** (after C is live):
   - **Step B** — run the token-revocation script (revokes download
     tokens on existing objects; hard cutover per Brad).
   - **Step D** — deploy the `storage.rules` flip.
   - Order within the event: flip rules, then revoke tokens (or together) —
     both vectors must close; either order leaves a brief window, which is
     fine pre-beta.
4. Smoke test: dashboard + public + embed playback (all via proxy) still
   works; a raw `firebasestorage.googleapis.com` URL returns 403.

Solo-user rollout (per `feedback_solo_user_rollout_style.md`) means
flip-and-debug rather than staged. Step D is the one with real blast
radius (breaks ALL audio if a playback consumer was missed) — the
PRs #491/#492 audit covered apps/web + mobile + embed, and Step C covers
RSS, so the consumer set is believed exhaustive. Verify before flipping.

---

## Audio-proxy access-control model (M6 — June 2026 security audit)

The June-2026 audit (M6) flagged that the audio proxy
(`apps/core-api/src/adapters/inbound/rest/audio.ts`) mints a signed URL for any
allowlisted object path (`audio/`, `prompts/`, `replies/`), checking only that
a `replies/{promptId}/…` path's parent prompt **exists** — not status,
visibility, or caller identity. Access reduces to **path unguessability +
the short-lived signed URL** (the "URL = capability" model).

**Decision: this is the accepted model, by architectural necessity — not an
oversight.** The proxy is consumed exclusively as native browser requests —
`<audio src={…}>` and `<a href={…} download>` (see `ReplyInteractiveFeed`,
`ReplyListItem`, `ReplyDetailPanel`, `ReplyFeedPanel`, RSS). Native
media/download requests send cookies but **cannot carry an
`Authorization: Bearer` header**, so per-request auth/ownership checks on this
route would break all playback and downloads. That's the whole reason the proxy
exists rather than handing out raw storage URLs.

Two fixes were considered and rejected for the A3 hardening pass:

- **Gate `replies/` on parent-prompt `status === 'live'`.** Rejected — reply
  audio is *private creator-dashboard content*, never served publicly, and the
  owner inbox surfaces **archived** prompts (`live-or-archived`). A liveness
  gate would 403 an owner replaying their own archived prompt's replies (a real
  regression) while still serving live-prompt reply audio to anyone who guesses
  the path (so it wouldn't actually close the hole).
- **Require auth/ownership.** Architecturally blocked by the native-consumption
  constraint above.

**The real hardening is this migration itself**, already in progress: object
access gated behind short-lived signed URLs minted per-request (1-hour TTL),
plus the Step-B/Step-D lockdown that revokes long-lived download tokens and
flips `storage.rules` so raw storage URLs 403. Once complete, the capability is
the time-boxed signed URL and path-guessing yields nothing without going through
the (rate-limited) proxy. No separate per-request auth layer is feasible on the
proxy. Tracked here rather than as a code change.

---

## Migration Strategy (original — superseded)

The original three-phase plan (API-proxy → lock-down storage → access-control,
with a `visibility` schema field) was **superseded by the "Revised plan" above**,
which shipped as the four-step A–D rollout. The as-written original is preserved
in git history (`git log -- specs/signed-url-migration.md`); it is not the
approach that landed and is omitted here to keep this doc to its shipped reality.
