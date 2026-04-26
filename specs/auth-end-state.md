# Authentication end-state spec

**Status:** approved 2026-04-26 (Brad). Implementation phased across PRs; phase 2.1 in flight at the time of this writing.

## Why this exists

`specs/client-caller-split.md` answered "where do `/api/v1/*` callers go?" but punted on a related question: **where does authentication ultimately live?** This spec is the long-horizon answer — it documents the target architecture so each subsequent PR can be evaluated against the same end-state, and so future-Brad doesn't have to reconstruct the reasoning.

The 2026-04-26 phase 2 incident (browser CSP blocked the cross-origin flip; `/auth/session` was incorrectly being sent to core-api) made the auth question concrete. With Brad's confirmation that `api.phonicfactory.com` can serve as a custom domain on the `vox-pop-core-api` App Hosting backend, a clean shared-cookie-domain architecture became feasible.

## Today's auth model (the starting point)

| Mechanism | Issued by | Used by | Lifetime |
| :-- | :-- | :-- | :-- |
| Firebase ID token (bearer) | Firebase Auth client SDK | `authenticatedApi` for all API calls | 1h, auto-refreshed by Firebase |
| `__session` cookie | apps/web `POST /api/v1/auth/session` | RSC's `verifySessionCookie()` gate (e.g. `apps/web/src/app/(dashboard)/layout.tsx`); ALSO accepted as a bearer-credential value by both backends | 5d (Firebase session cookie default) |

Both `apps/web/src/lib/api/auth-helper.ts` and `apps/core-api/src/lib/auth/session-verifier.ts` accept either an ID token or a session cookie under `Authorization: Bearer <value>` (per `memory/project_migration_current_state.md` § Operational state). The cookie sync runs every time Firebase Auth state changes (`apps/web/src/components/auth/FirebaseAuthProvider.tsx:94`).

**Why two mechanisms?** RSC server-side cannot read Authorization headers from a `next/navigation` page load — only cookies. So apps/web syncs the bearer-token state into a cookie, which RSC then reads. The cookie is **per-origin by browser design**: the `Set-Cookie` response from `/auth/session` only attaches to the apps/web origin.

## End-state: shared cookie domain on `*.phonicfactory.com`

| Surface | Auth | Notes |
| :-- | :-- | :-- |
| **apps/web RSC** (server-side) | `__session` cookie via `verifySessionCookie()` | Cookie set by core-api with `Domain=.phonicfactory.com` so it's sent to both `voxpop.phonicfactory.com` and `api.phonicfactory.com`. |
| **apps/web client** (browser) | `Authorization: Bearer <firebase-id-token>` to `api.phonicfactory.com` | Same Firebase Auth flow as today; the bearer is the durable interface. |
| **apps/mobile** (Expo native) | `Authorization: Bearer <firebase-id-token>` to `api.phonicfactory.com` | Bearer-only; no cookies. CORS doesn't apply to native fetches. |
| **apps/embed** (third-party iframe) | Anonymous via `/uploads/pending`, OR bearer for authenticated replies | Same `api.phonicfactory.com`. |
| **Self-hosters** | Pluggable `TokenVerifier` interface in core-api | Wire Firebase / Auth0 / DID / their own. apps/web is the closed half — they bring their own auth-issuance frontend. |

apps/web has **zero** `/api/v1/*` endpoints. The full public API surface lives in `apps/core-api/`, which mirrors to `github.com/bbthorson/vox-pop-core`.

## Why this works

1. **Cookie scoping.** A cookie set with `Domain=.phonicfactory.com; Path=/; HttpOnly; Secure; SameSite=None` is sent on requests to **any** subdomain of `phonicfactory.com`. Browsers allow a cross-origin response to set such a cookie when CORS `credentials: true` is in play and the request was made with `credentials: 'include'`. The cookie's `Domain` attribute makes it visible to siblings.
2. **Bearer is the durable contract.** Web (browser), web (RSC, via cookie value forwarded as Bearer for backend-to-backend calls), mobile, and embed all hit core-api with `Authorization: Bearer <something>`. Today that something is a Firebase ID token; eventually it could be a DID-based JWT (per `specs/4c-atproto-prompts.md`'s "Strategic Alignment Notes"). Swapping the issuer is a `TokenProvider` swap on the client side and a `TokenVerifier` swap on the server side. **The bearer contract is unchanged underneath.**
3. **One source of truth for API + docs.** Once `/auth/session` lives in core-api, the public mirror represents the full public API. Documentation can be served by core-api itself at `api.phonicfactory.com/docs` (auto-generated from Zod schemas via `@asteasolutions/zod-to-openapi` + Swagger UI) so docs travel with code; self-hosters get their own docs URL automatically.

## Phased path

Each phase is a separate PR (or a small batch). Each is independently shippable; rollback to the previous phase via env-var unset where applicable.

### Phase 2.1 — surgical fix to current incident (in flight)

- **CSP `connect-src`**: read `NEXT_PUBLIC_CORE_API_BASE_URL` at build time in `apps/web/next.config.mjs` and append it to `connect-src` dynamically. When the env var is unset, CSP omits core-api (today's behavior). When set, CSP includes whatever URL the client also points at — eliminates the "two-things-need-to-be-in-sync-but-aren't" bug class that caused the phase 2 incident.
- **`/auth/session` carve-out**: in `apps/web/src/lib/api/client.ts`, add `isSameOriginPath()` that returns true for `/auth/session` (and any future cookie-bound path). `request()` and `raw()` honor this — the auth/session POST always uses the relative `BASE_PATH`, never the cross-origin `BASE`. Documents the per-origin-cookie constraint at the code level instead of just in spec text.
- **No production behavior change** until `NEXT_PUBLIC_CORE_API_BASE_URL` is set. Phase 2.1 is purely the foundation for re-flipping cleanly.

### Phase 2.5 — re-flip on the new domain

- Wait for `api.phonicfactory.com` cert to mint (currently `CERT_VALIDATING` per `apphosting list_backends`).
- Update `apphosting.yaml` (apps/web): set `CORE_API_BASE_URL` and `NEXT_PUBLIC_CORE_API_BASE_URL` both to `https://api.phonicfactory.com`. CSP follows automatically (phase 2.1).
- Update `apps/core-api/apphosting.yaml`: add `https://voxpop.phonicfactory.com` to `ALLOWED_ORIGINS` (already there) — this stays the apps/web origin sending requests.
- Optional cleanup: rename `CORE_API_BASE_URL` to `https://api.phonicfactory.com` even though the existing `vox-pop-core-api--vox-pop-simple.us-east4.hosted.app` would still work; consolidating on the custom domain is cleaner long-term.
- Burn-in: 24h per `memory/feedback_solo_user_rollout_style.md`.

### Phase 4.0 — port `/auth/session` to core-api with shared cookie domain

- Add `POST /api/v1/auth/session` and `DELETE /api/v1/auth/session` handlers to `apps/core-api/src/routes/auth-session.ts` (new). Verify the bearer ID token, set `__session` cookie with `Domain=.phonicfactory.com; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=<5d>`.
- Update `apps/web/src/lib/api/client.ts`: remove the `/auth/session` carve-out from `SAME_ORIGIN_PATHS`. Cross-origin auth/session call now flows to core-api on `api.phonicfactory.com`. The browser writes the cookie scoped to `.phonicfactory.com`, so apps/web's RSC `verifySessionCookie()` reads it on the next page load.
- Add `credentials: 'include'` to the auth/session call specifically (or for all calls; needs auditing for intent — bearer tokens don't need cookies forwarded, but enabling `credentials: 'include'` globally is harmless if CORS allowlist is correct).
- Delete `apps/web/src/app/api/v1/auth/session/route.ts`. Update `specs/api-ledger.md`: change the row's status from `web-only-by-design` to `parity` (now-ported), or just remove it from the apps/web column.
- Update `memory/project_browser_origin_endpoints_stay.md` to drop the `/auth/session` reference.

### Phase 4.x — retire the rest of apps/web's `/api/v1/*` handlers

- All `parity` rows from `specs/api-ledger.md` get deleted from apps/web. The audio proxy (`/api/v1/audio`) gets its caller (`getAudioProxyUrl` in `apps/web/src/config/dashboard.ts`) updated to point at `api.phonicfactory.com/api/v1/audio` directly; `media-src` in CSP gets `api.phonicfactory.com` added (also via env-var-driven composition).
- After this phase, `find apps/web/src/app/api/v1 -name route.ts` returns only the by-design retain list: `csp-report`, `webhooks/sip/*`, `users/me/call-forwarding/*`, `users/me/phone-lookup`, `atproto/*` (until those move per `memory/project_browser_origin_endpoints_stay.md`).

### Phase 4.5 — `/docs` at `api.phonicfactory.com/docs`

- Generate an OpenAPI 3.x spec from the Zod schemas in `packages/shared` and route handlers using `@asteasolutions/zod-to-openapi` (or similar). Wire it as a build-time generator step.
- Serve Swagger UI (or Redoc) at `api.phonicfactory.com/docs` from a new Hono route in `apps/core-api`. Cache headers permissive — these are static-after-deploy.
- The mirror at `github.com/bbthorson/vox-pop-core` self-documents: a self-hoster's `api.theirhost.com/docs` automatically reflects their schema set.
- Bonus: the OpenAPI spec at `api.phonicfactory.com/openapi.json` becomes the contract that mobile + embed code-gen against (instead of hand-rolling client types).

### Phase 5 — pluggable TokenVerifier interface for self-hosters

- Refactor `apps/core-api/src/lib/auth/session-verifier.ts` from a Firebase-coupled implementation to a `TokenVerifier` interface + a Firebase implementation that lives behind it. Constructor injection at app boot.
- Self-hosters provide their own implementation (Auth0, Cognito, custom JWT, etc.) by wiring a different verifier in `apps/core-api/src/services/core-services-firebase.ts` (or a non-Firebase counterpart).
- The bearer contract on the wire is unchanged: clients send `Authorization: Bearer <token>`; whatever produced the token is opaque to the API.

### Phase 6 — AT Protocol DID-as-identity migration

- Per `specs/4c-atproto-prompts.md` § "What this leaves open" and `specs/lexicons.md` § Strategic Alignment Notes: long-term, user identity moves from Firebase UID to DID.
- Concretely: `apps/web/src/lib/api/authenticated-client.ts` swaps its `TokenProvider` from Firebase to a DID-based one. core-api's `TokenVerifier` (per phase 5) swaps from Firebase to a DID verifier.
- The bearer contract on the wire is unchanged. Issuer/verifier modules swap.
- Mobile follows the same swap.

## Out of scope for this spec

- **Identity model migration (Firebase UID → DID).** That's its own multi-month spec when it lands; this spec just makes sure the auth-token machinery is structured so it can swap underneath.
- **Multi-org / multi-tenant identity.** Today orgs are a custom-claim layer over Firebase UID; that doesn't change in any of the phases above.
- **Mobile rearchitecture (native voicemail vs. server routing)** per `memory/project_mobile_rearchitecture.md`. Orthogonal — that's about the IVR audio capture path, not auth.
- **API rate-limiting / abuse-prevention auth.** That's handled by `rateLimit()` middleware per-endpoint and isn't affected by where the bearer comes from.

## Verification anchor

After phase 4.0 lands:
- `find apps/web/src/app/api/v1 -name route.ts` includes `auth/session/route.ts` → should return zero `auth/session` rows.
- Browser console on `voxpop.phonicfactory.com` shows `Set-Cookie: __session=…; Domain=.phonicfactory.com` from `api.phonicfactory.com` after auth.
- Loading the dashboard SSR-renders without errors (cookie made it through to apps/web origin).
- `gh api repos/bbthorson/vox-pop-core/contents/apps/core-api/src/routes/auth-session.ts` returns the new file (mirror sync working).

After phase 4.x:
- `find apps/web/src/app/api/v1 -name route.ts` returns only the by-design retain list.

After phase 4.5:
- `curl https://api.phonicfactory.com/docs` returns Swagger UI HTML.
- `curl https://api.phonicfactory.com/openapi.json` returns a valid OpenAPI 3.x document covering every row in `specs/api-ledger.md` that has `parity` or `core-only` status.
