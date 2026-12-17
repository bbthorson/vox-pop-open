---
status: active
last_validated: 2026-12-09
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

## Hosts

Every surface is a Cloudflare Worker. The `prompts.` subdomain is retired —
apps/public serves the apex, and share links point there
(`PUBLIC_BASE_URL` in `packages/bff-client/config/app.ts`).

| Surface | App | Host |
| :--- | :--- | :--- |
| Marketing + public capture (profiles, prompt pages, oEmbed) | `apps/public` | apex `voxpop.audio` |
| Inbox / dashboard | `apps/web` | `inbox.voxpop.audio` |
| API (BFF) | `apps/vox-pop-api` | `api.voxpop.audio` |
| Embed widget (`widget.js` + iframe) | `apps/embed` | `embed.voxpop.audio` |
| Telephony (Twilio webhooks, call forwarding) | `apps/telephony` | `telephony.voxpop.audio` |
| Audio (canonical blobs, `embed.url`) | Antiphony (separate repo) | `api.antiphony.dev` |

## A. Config / domain drift (the silent killers) — check first

- [ ] `https://inbox.voxpop.audio/api/v1/atproto/client-metadata.json`
      → `client_id`, `client_uri`, `redirect_uris` all on **`inbox.`**. The
      `client_id` derives from `NEXT_PUBLIC_BASE_URL` in `apps/web/.env.production`;
      a mismatch makes the PDS reject login.
- [ ] Dashboard devtools console: no CSP violations for `api.voxpop.audio`,
      `api.antiphony.dev` (`media-src` — audio) or `telephony.voxpop.audio`.
      These come from `NEXT_PUBLIC_*` values that are **build-time** inlines,
      so fixing one needs an apps/web redeploy.
- [ ] The BFF's `ALLOWED_ORIGINS` (`apps/vox-pop-api/wrangler.jsonc`) includes
      the apex, `inbox.` and `embed.` — a missing origin shows up as a CORS
      "Failed to fetch", not a 4xx.

## B. Auth (AT Protocol)

- [ ] On `inbox.voxpop.audio/login`, enter a Bluesky / ATmosphere handle →
      redirects to the PDS → authorize → lands on the dashboard at `/` (no
      `?error=atproto_…` bounce).
- [ ] Reload — the session sticks (no redirect back to `/login`).

## C. Create → capture → inbox (the core loop)

- [ ] `/prompts/new`: record a prompt, publish. It lands on the **Prompts** tab
      with that prompt's detail pane open, leading with the "Share this prompt"
      callout.
- [ ] Refresh there: the callout is **gone** (`?share=1` is one-shot) but the
      prompt stays selected.
- [ ] **Share** from the callout → the share dialog's link opens on the apex
      **`voxpop.audio/@handle/promptId`** and renders the prompt (not a 404,
      not the inbox host).
- [ ] On a **second device / incognito**, open that link, record a reply,
      submit. The phone-OTP sheet appears; the SMS code (Twilio Verify via the
      BFF) arrives and verifies; the success state shows.
- [ ] Back in the inbox: the reply appears.
- [ ] Within a few minutes the reply shows a **transcript** (produced by
      Antiphony, read off `embed.transcript`). On a `creator_pro` account it
      also gets **sentiment / energy / engagement** scores — Clef on Workers AI,
      run by the BFF as soon as Antiphony's webhook reports the transcript, or
      by the enrichment sweep (every 30 minutes) if the webhook is missed;
      there are no AI summaries or tags. On a free account the insights slot shows the upsell
      instead (`aiStatus: 'gated'`).

## D. Share surfaces

- [ ] **Embed code** from the share menu → paste the snippet into a scratch HTML
      file, open it: `widget.js` loads from **`embed.voxpop.audio`** and the
      widget **renders the prompt**. Record in the widget: it uploads
      anonymously and redirects the top frame to the prompt page with
      `?pending=…` for phone verification.
- [ ] The public URL shown in **Settings** matches what **Copy link** produces
      (both on the apex, same `@handle/promptId`).

## E. Settings / channels

- [ ] `/settings` loads; the live profile preview renders; the
      **Channels** overview renders without error (call forwarding reaches
      `telephony.voxpop.audio`).
- [ ] Push notifications prompt works (optional per device). Browsers use Web
      Push with VAPID keys; there is no Firebase anywhere.

## When something fails

The fix is almost always **config**, not code:

- **Build-time origins** (`NEXT_PUBLIC_*`): `apps/web/.env.production`, and the
  equivalent `.env.production` in `apps/public` / `apps/embed`. Inlined at build,
  so they need a **redeploy** of that app.
- **Runtime vars**: each app's `wrangler.jsonc` `vars` (e.g. the BFF's
  `ALLOWED_ORIGINS`, `ANTIPHONY_API_BASE_URL`). Secrets via
  `npx wrangler secret put … --name <worker>`; the list is in each
  `wrangler.jsonc`'s secrets comment.
- **Web push**: the BFF's `VAPID_PRIVATE_KEY` secret and the matching public
  key the web app is built with (`NEXT_PUBLIC_VAPID_PUBLIC_KEY` in
  `apps/web/.env.production`). Check `GET /health` → `webPush.ok` on
  `vox-pop-api` to verify the Worker has all three VAPID vars bound; the web
  client will automatically replace stale subscriptions whose
  `applicationServerKey` does not match when the user re-enables notifications.
- **Blob CORS**: R2 bucket settings in the Cloudflare dashboard.
- **Audio**: Antiphony serves it; a playback failure with no network request is
  the inbox CSP `media-src` (above), one with a 4xx is Antiphony's side.

Keep this list in lockstep with `packages/bff-client/config/app.ts` (the host
defaults) and the `vars` in each app's `wrangler.jsonc`.
