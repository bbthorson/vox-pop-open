---
status: active
last_validated: 2026-09-03
---

# Beta smoke test

A fast, **manual** pass over the core journeys to run **after every production
deploy** (and before inviting beta testers). It exists because the
multi-app/multi-domain split means a green CI can still ship a broken product:
the recurring failure mode is **domain / config drift** — one origin or allowlist
out of sync silently breaks login, capture, share, or embeds while every unit
test stays green.

Target: ~10 minutes. You need a second device (or an incognito window + phone)
to exercise the responder side.

## Domains (voxpop.audio; mid-cutover — see docs/url-migration.md)

Old `*.voxpop.phonicfactory.com` origins stay live in parallel until logs show
no traffic; test the `voxpop.audio` origins that have finished DNS/SSL cutover.

| Surface | Host |
| :--- | :--- |
| Inbox / dashboard (`apps/web`) | `inbox.voxpop.audio` |
| Public capture (`apps/public`) | `prompts.voxpop.audio` |
| API (BFF) | `api.voxpop.audio` |
| Embed widget (`apps/embed`) | `embed.voxpop.audio` |
| Marketing | apex `voxpop.audio` |

## A. Config / domain drift (the silent killers) — check first

These have each broken production at least once. With dashboard devtools open,
there should be **no 403s** from `*.googleapis.com` on the login page.

- [ ] `https://inbox.voxpop.audio/api/v1/atproto/client-metadata.json`
      → `client_id`, `client_uri`, `redirect_uris` all on **`inbox.`** (not `app.`).
- [ ] Login page console: **no** `firebaseinstallations` / `identitytoolkit` /
      `analytics` **403 "Requests from referer … are blocked"** (→ API-key HTTP
      referrer allowlist missing the host).
- [ ] Firebase Auth → Authorized domains includes `inbox.` + `prompts.`.
- [ ] Storage bucket CORS (`gsutil cors get gs://vox-pop-simple.firebasestorage.app`)
      includes `inbox.` + `prompts.`.
- [ ] core-api `ALLOWED_ORIGINS` includes `inbox.` + `prompts.`.

## B. Auth (Bluesky)

- [ ] On `inbox.voxpop.audio/login`, "Sign in with Bluesky" → enter
      handle → redirects to the PDS → authorize → lands on `/dashboard` (no
      `?error=atproto_…` bounce).
- [ ] Reload `/dashboard` — session sticks (no redirect back to `/login`).

## C. Create → capture → inbox (the core loop)

- [ ] `/prompts/new`: record a prompt, publish. It lands on the **Prompts** tab
      with that prompt's detail pane open, leading with the "Share this prompt"
      callout — not on the Replies inbox.
- [ ] Refresh there: the callout is **gone** (`?share=1` is one-shot) but the
      prompt stays selected.
- [ ] **Share** from the callout (or the pane's share action) → the share dialog
      opens; its link opens on **`prompts.`** and renders the prompt (not a
      404 / not the inbox host).
- [ ] On a **second device / incognito**, open that link, record a reply, submit
      (audio uploads, success state shows).
- [ ] Back in the inbox **Replies** tab: the reply appears.
- [ ] Within a few minutes the reply gets **transcription + summary** (AI
      enrichment via `functions/`); sentiment shows on the Performance tab.

## D. Share surfaces

- [ ] **Embed Code** from the share menu → paste the snippet into a scratch HTML
      file, open it: the `<script>` loads (from `prompts.`) and the widget iframe
      **renders the prompt** (not a 404).
- [ ] The public URL shown in **Settings** matches what **Copy Link** produces
      (both the live host, same `@handle/promptId`).

## E. Settings / channels

- [ ] `/settings` loads; the live profile preview renders; the Inbound/Outbound
      **Channels** overview renders without error.
- [ ] Push notifications prompt works (optional per device).

## When something fails

The fix is almost always a **config**, not code — see the recurring culprits:

- API-key HTTP referrers: Google Cloud Console → Credentials → the browser key.
- Auth authorized domains: Firebase Console → Auth → Settings.
- Blob CORS: an R2 bucket setting in the Cloudflare dashboard. (Was a
  `gcloud storage buckets update --cors-file=cors.json` against the Firebase
  Storage bucket until that bucket was retired; the file is gone.)
- Per-app origins: `apphosting.*.yaml` (`NEXT_PUBLIC_BASE_URL`,
  `NEXT_PUBLIC_PUBLIC_BASE_URL`, `CORE_API_BASE_URL`, `ALLOWED_ORIGINS`). These are
  **build-time** — they require a **redeploy**, not just a config edit.

Keep this list in lockstep with `specs/apps-public-split.md` (the domain map) and
the phase-7 `voxpop.com` cutover (when the public host flips to the apex, update
section "Domains" + the `NEXT_PUBLIC_PUBLIC_BASE_URL` expectations).
