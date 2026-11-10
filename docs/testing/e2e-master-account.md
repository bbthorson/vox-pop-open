# E2E Testing with Master Account

To test features requiring the Master Account (e.g., system ownership), we use a
programmatic login flow that bypasses the UI.

## Prerequisites

1.  **Environment variable (optional):** `E2E_MASTER_ACCOUNT_UID` names the uid
    to sign in as. The spec falls back to `vox-pop-master` when it is unset.
2.  **The local stack.** `npm run dev:stack` brings up the BFF, apps/web and an
    in-process PGlite database (`docs/local-dev.md`); there are no emulators.
    `/api/auth/e2e-login` provisions through the BFF's
    `POST /api/v1/system/dev/users`, which answers 404 unless the BFF is running
    with `VOXPOP_LOCAL_DEV=true` (`dev:stack` sets it).
3.  **`NODE_ENV` must be `development` or `test`, and `NEXT_PUBLIC_DEV_LOGIN`
    must be `true`,** for apps/web to expose the route at all. `next dev` plus
    the committed `apps/web/.env.development` gives you both.

## Login Flow

One request:

```
POST /api/auth/e2e-login   { "uid": "<E2E_MASTER_ACCOUNT_UID>" }
```

It ensures a user row exists in Postgres, mints a session through
`completeServerLogin` — the same path the AT Protocol callback uses — and sets
the `__session` and `vp_refresh` cookies on the response. The credentials are
repeated in the JSON body (`accessToken` / `accessExpiresAt` / `refreshToken`)
for callers that cannot read a per-origin `Set-Cookie`.

It leaves the account **unonboarded** — a `users` row whose `handle`
is empty, which is what the BFF's own signin path writes on first sight of a uid.
That is deliberate: `(dashboard)/layout` keys its `/onboard` redirect on the empty
handle, and that redirect is what `apps/web/e2e/dashboard-protection.spec.ts` asserts. A
spec that needs a complete profile should sign in as a seeded fixture through
`/api/auth/dev-login` instead.

> **The old three-step flow is gone** (2026-08-15, `docs/tech-debt.md` § Drift #8).
> It fetched a Firebase custom token here, exchanged it at the Identity Toolkit
> for an ID token, and POSTed that to `/api/auth/session`. All three steps were
> dead: identity phase 1 removed the Firebase client SDK from the browser, phase 2
> made the BFF sign its own session JWTs, and `/api/auth/session` does not exist
> (its `/api/v1/` sibling has been DELETE-only since). `NEXT_PUBLIC_FIREBASE_API_KEY`
> is no longer part of the setup.

## Playwright Implementation

See `apps/web/e2e/master-account.spec.ts` for a reference implementation.
