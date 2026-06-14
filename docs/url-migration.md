# Production URL migration registry

A registry of every place a production hostname is hardcoded, so an
eventual brand-domain migration (today: `phonicfactory.com`; planned:
`voxpop.audio` if/when acquired) has a checklist instead of a grep
party.

Pattern modelled on [`docs/feature-gates.md`](./feature-gates.md): an
append-only list, edited as new touch-points land. Update this file
whenever a PR adds a new hardcoded production URL.

## Active subdomains

| Subdomain | App | Where it's pinned |
|---|---|---|
| `voxpop.phonicfactory.com` (+ `www.` variant) | apps/web | env var + several config files (see touch-point list); `cors.json` carries both apex and `www.` |
| `api.phonicfactory.com` | apps/core-api | env var + downstream callers' configs |
| `embed.phonicfactory.com` | apps/embed | `.env.production` + apphosting CORS + canonical-link fallback |
| `tel.*.phonicfactory.com` (planned) | apps/telephony | not yet provisioned — apphosting.yaml drafted |
| `docs.phonicfactory.com` (planned) | vox-pop-core/docs | currently at the `*.web.app` default; apps/web pins the same URL as the `DOCS_URL` fallback (see touch-points) |

The default Firebase Hosting `*.web.app` and App Hosting
`*.hosted.app` URLs stay valid even after custom-domain cutover —
keep them in CORS allowlists alongside the custom domains so direct-
URL access doesn't break.

## Touch-points

Files that hardcode a `phonicfactory.com` (or default `*.web.app` /
`*.hosted.app`) URL, in alphabetical-ish order. For each, the
canonical migration step is "replace the hostname literal" — comments
in the file describe the role each origin plays.

### Runtime config (deploy-affecting)

- `cors.json` — Cloud Storage CORS allowlist for the audio bucket.
- `apphosting.yaml` (root) — the apps/web (`vox-pop-simple`) App
  Hosting backend's env + `runConfig.publicDomain`.
- `apps/core-api/apphosting.yaml` — `ALLOWED_ORIGINS` (the big one;
  every browser-direct subdomain lives here).
- `apps/telephony/apphosting.yaml` — `CORE_API_BASE_URL`,
  `WEB_BASE_URL`, `ALLOWED_ORIGINS`.
- `apps/embed/.env.production` — Vite build-time
  `VITE_CORE_API_BASE_URL` + `VITE_HOST_APP_BASE_URL`. **Baked into
  the bundle at build time** — rebuild + redeploy apps/embed after
  changing.
- `apps/web/src/app/(public)/[handle]/[promptId]/page.tsx` —
  hardcoded `EMBED_BASE_URL` fallback for the canonical link.
- `apps/web/src/config/app.ts` — `DOCS_URL` fallback
  (`NEXT_PUBLIC_DOCS_URL`); the canonical developer-docs site that the
  footer "Developer Docs" link and the `/docs` redirect point at.
- `apps/web/next.config.mjs` — the `/docs` → docs-site redirect
  destination (mirrors the `DOCS_URL` fallback; keep the two in sync).
- `functions/.env.example` — `APP_BASE_URL`, `APP_DOMAIN` defaults.
- `functions/src/services/videoService.ts` — fallback when
  `APP_DOMAIN` env is unset.
- `functions/src/triggers/replies.ts` — fallback when `APP_BASE_URL`
  / `NEXT_PUBLIC_BASE_URL` env is unset.

### Documentation (search-friendly mentions; not load-bearing)

- `apps/embed/README.md` — operator instructions reference
  `embed.phonicfactory.com`.
- `apps/embed/package.json` `description`.
- `apps/embed/src/lib/config.ts` doc comment (example URL).
- `apps/telephony/.env.example` comment.
- `docs/SECURITY.md` — security contact reference.
- `packages/embed-ui/src/components/ReplyDot.tsx` doc comment
  (example URL).
- `specs/auth-architecture.md` — cross-origin topology table.
- `docs/decisions/client-caller-split.md` — historical decision record.
- `specs/decoupling-migration.md` — Phase-4 narrative.
- `specs/drafts/embed-widget-carve-out.md` — draft proposal.

### Not in scope for a hostname migration

These reference `voxpop.audio` as an **AT Protocol NSID** (a
permanent identifier in atproto's reverse-DNS namespace), not as a
DNS hostname. They do NOT change if the brand domain changes —
NSIDs are stable identifiers per spec.

- `lexicons/com/voxpop/audio/prompt.json`
- `lexicons/README.md`
- `packages/shared/nsid.ts`
- `packages/shared/types/records.ts` (AT URI examples)
- `packages/core/services/atproto-lexicon.ts` + test
- `specs/4c-atproto-prompts.md` (lexicon spec lives at `lexicons/README.md` post-4c)

(If the brand migrates AND we want NSIDs to track it, that's a
breaking lexicon change requiring publish-side migration of every
prompt record — much heavier than a DNS cutover. Keep NSIDs as
`com.voxpop.*` for now even if the brand moves.)

## Migration playbook (rough sketch)

When the new apex (`voxpop.audio` or similar) is acquired and DNS
is ready:

1. **Allowlists first** — add the new origins to
   `apps/core-api/apphosting.yaml` `ALLOWED_ORIGINS`, `cors.json`,
   and (if extracted) other tier-2 apphosting allowlists.
   Auto-syncs to the public mirror + redeploys core-api.
2. **DNS cutover** — add custom domains to each Firebase
   site/backend (App Hosting for web/core-api/telephony, Hosting
   for embed/docs). Wait for SSL provisioning.
3. **Config flip** — flip the runtime URLs:
   - apphosting.yaml env values (web, core-api, telephony)
   - `apps/embed/.env.production` (rebuild + redeploy)
   - `functions/.env.example` + the prod Firebase Functions env
   - `apps/web/src/app/(public)/[handle]/[promptId]/page.tsx`
     `EMBED_BASE_URL` fallback
4. **Auth-cookie scope** — the `__session` cookie is set by
   `apps/web/src/lib/api/session-management.ts` without an explicit
   `Domain` attribute, so it scopes to the setting host
   automatically (today: `voxpop.phonicfactory.com`). After the
   apps/web custom-domain cutover the cookie will re-scope to the
   new host on the next session creation; no code change required.
   Cross-origin reads by core-api happen via bearer-forwarding in
   `coreApiFetch`, not via cookie travel — see
   `specs/auth-architecture.md` § Cross-Origin Topology. Old
   sessions on the previous host expire naturally; re-authentication
   happens transparently via the bearer token.
5. **Drop the old allowlist entries** — only after enough time
   has passed that no active client is still hitting
   `phonicfactory.com` URLs. Watch core-api access logs for
   `Origin: https://*.phonicfactory.com` before pruning.

Update this file as the migration progresses — note completed steps
inline so the next operator can pick up where the last left off.
