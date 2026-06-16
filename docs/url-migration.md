# Production URL migration registry

A registry of every place a production hostname is hardcoded, so an
eventual brand-domain migration (today: `phonicfactory.com`; planned:
`voxpop.audio` if/when acquired) has a checklist instead of a grep
party.

Pattern modelled on [`docs/feature-gates.md`](./feature-gates.md): an
append-only list, edited as new touch-points land. Update this file
whenever a PR adds a new hardcoded production URL.

**Naming convention (decided 2026-06-16): nest every VoxPop surface under
`voxpop.phonicfactory.com`** — i.e. `embed.voxpop.…`, `docs.voxpop.…`,
`api.voxpop.…` — rather than the old flat `embed.phonicfactory.com` /
`api.phonicfactory.com`. Rationale: namespaces the product inside the company
domain, enables a shared `.voxpop.phonicfactory.com` cookie parent, and maps
1:1 onto a future `*.voxpop.audio` cutover (swap the parent). Migration is
lazy — live flat domains stay valid in parallel until each surface is moved.
The authoritative target scheme is the **Active subdomains** table below.

## Active subdomains

| Surface | Live origin today | Target (nested scheme) | Status |
|---|---|---|---|
| apps/web | `voxpop.phonicfactory.com` (+ `www.`) | apex role **TBD** (marketing / dashboard / public split — see Q2) | **live**; `cors.json` carries apex + `www.` |
| apps/core-api | `api.phonicfactory.com` | `api.voxpop.phonicfactory.com` | **live**; nested cutover **deferred** — parallel-domain migration, bundle with the web/public origin changes so client base-URLs + CORS get touched once |
| apps/embed (`vox-pop-embed` Hosting site) | `vox-pop-embed.web.app` | `embed.voxpop.phonicfactory.com` | **cert minting (2026-06-16)**; not functional until added to core-api `ALLOWED_ORIGINS` (see follow-up below) |
| vox-pop-core/docs (Starlight) | `*.web.app` default | `docs.voxpop.phonicfactory.com` | **cert minting (2026-06-16)** |
| apps/telephony | — | `tel.voxpop.phonicfactory.com` (planned) | not provisioned — `apphosting.yaml` drafted |

> **Correction (2026-06-16):** an earlier version of this table listed
> `embed.phonicfactory.com` as live and pinned. It was **never provisioned** —
> embed has only ever served from `vox-pop-embed.web.app`. The first custom
> domain for embed is the nested `embed.voxpop.phonicfactory.com` above.

**Follow-up to make `embed.voxpop.phonicfactory.com` functional** (docs-only
until done): add `https://embed.voxpop.phonicfactory.com` to core-api
`ALLOWED_ORIGINS` — on the **mirror's root `apphosting.yaml`**, NOT
`apps/core-api/apphosting.yaml` (the dead file; see `docs/tech-debt.md` #5 —
this is the exact spot the A6 CORS incident bit). The embed bundle's
`VITE_*` base URLs point at what embed *calls* (the API + host app), not its
own domain, so no rebuild is needed just to serve at the new domain.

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
- **mirror root `apphosting.yaml`** (in `bbthorson/vox-pop-core`) —
  `ALLOWED_ORIGINS` (the big one; every browser-direct subdomain lives
  here). NOTE: `apps/core-api/apphosting.yaml` in THIS repo is **dead
  config** — core-api deploys the mirror's *root* yaml. Edit the mirror.
  See `docs/tech-debt.md` #5.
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

1. **Allowlists first** — add the new origins to core-api
   `ALLOWED_ORIGINS` (the **mirror root `apphosting.yaml`** — NOT
   `apps/core-api/apphosting.yaml`, which is dead config; see #5 in
   `docs/tech-debt.md`), `cors.json`, and (if extracted) other tier-2
   apphosting allowlists. Redeploys core-api.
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
