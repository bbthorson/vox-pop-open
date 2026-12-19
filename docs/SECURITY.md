---
status: active
last_validated: 2026-12-18
---

# Security Architecture Notes

**To report a vulnerability, see the disclosure policy in the root
[`SECURITY.md`](../SECURITY.md)** (private channel: security@voxpop.audio; do
not open a public issue). This document holds the architecture notes: the
controls in place and the design decisions behind them.

## Platform Security Posture

The controls that protect what ships to production:

- **`master` is protected by a repository ruleset.** Every change lands through
  a pull request — direct pushes are refused, including for the maintainer, and
  there are no bypass actors. Force-pushes and branch deletion are refused.
- **Deploys are gated on CI.** Each service deploys only after CI passes on the
  merged commit (`workflow_run` chained off CI completion), so a red build
  cannot ship. Every deployed Worker stamps its commit at deploy time and
  exposes a version/`/health` endpoint that asserts it, so "what is deployed"
  cannot silently diverge from "what is running."
- **Schema migrations run inside the deploy path**, not by hand, so code never
  reaches production against an unmigrated schema.
- **Supply chain:** every GitHub Action is pinned to a commit SHA, with
  Dependabot configured to keep those pins current. CI runs with a
  least-privilege (`contents: read`) token declared per workflow.
- **Input validation:** every API input and output is validated with Zod, and
  so are database reads that go through the store adapters. That is the
  convention rather than a universal guarantee: a few multi-statement
  transactions read rows from a raw `client.query` and cast the column instead
  of parsing it (for
  example `apps/vox-pop-api/src/adapters/outbound/postgres/user-identity-write.ts`).
  Custom ESLint rules enforce the response
  envelope, ban Firebase data access, and require HTTPS URLs.
- **Rate limiting** is Postgres-backed with shared presets applied per route
  (`apps/vox-pop-api/src/adapters/outbound/postgres/rate-limit-store.ts`).
- **Browser hardening:** the web app sets a Content-Security-Policy (with a
  violation-report endpoint) and HSTS.

## Known Design Decisions

- **Audio blobs are owned by the Antiphony platform and Cloudflare R2**, not by
  this app. They are served via short-lived signed URLs or direct content
  addresses; the client-facing `AudioEmbedView.url` is narrowed to an
  `https://` URL. Staged uploads land in a dedicated R2 bucket
  (`apps/vox-pop-api/src/adapters/outbound/r2/staged-audio-store.ts`). There is
  no Firebase Storage.
- **Authentication uses BFF-issued session JWTs.** The session cookie is
  forwarded to the BFF as a Bearer token and verified server-side by
  `apps/vox-pop-api/src/lib/auth/session-verifier.ts`. Creators authenticate via
  atproto (Bluesky) OAuth; phone responders authenticate via one-time-passcode.
  There is **no Firebase Auth** — `firebase-admin` is banned by ESLint
  (`no-firebase-data-access`) and does not run on the Cloudflare Workers
  runtime.
- **Contact PII: phone numbers encrypted at rest 2026-10-23, user email no
  longer stored since 2026-10-28; not yet closed.** Reviewed 2026-12-18.
  *Exposure:* a creator no longer receives a replier's phone number beside a
  public identity: when the replier has a handle, it is omitted server-side from
  `GET /api/v1/people` and from the composed reply reads, through the one check
  in `apps/vox-pop-api/src/lib/contact-pii.ts`, which also makes the owner's view
  of a replier an allowlist of the public profile fields. Phone-only contacts (no
  handle) are unchanged. *At rest:* `users.phone_number` is gone
  (`apps/vox-pop-api/migrations/0015_users_contact_pii_encrypted.sql`); each
  value is a keyed blind index (HMAC-SHA-256) for lookups plus AES-256-GCM
  ciphertext bound to its uid, under keys held only in Worker secrets
  (`PII_ENCRYPTION_KEYS`, `PII_BLIND_INDEX_KEY`; scheme in
  `apps/vox-pop-api/src/lib/pii-crypto.ts`). This protects a dump, a backup, a
  copied branch or an injected `SELECT`; it does not protect against a
  compromised Worker, which holds the keys. *Email:* sign-in is AT Protocol
  only, so Vox Pop keeps no user email: the stored addresses were cleared
  (`apps/vox-pop-api/migrations/0016_users_clear_email.sql`) and their columns
  dropped (`apps/vox-pop-api/migrations/0020_drop_users_email_columns.sql`), and
  organization invites address an AT Protocol DID rather than an email address
  (`apps/vox-pop-api/migrations/0026_org_invites_atproto_and_tier_backfill.sql`).
  *Still open:* an organization's billing email (`organizations.billing_email`)
  and the user's own call-forwarding number (in the forwarding config's
  `settings`) are still plaintext; the scheme has not had an
  applied-cryptography review; and backups and branches taken before migrations
  0015 and 0016 must be purged before real users are onboarded. Plan:
  `specs/drafts/relationship-prompt-depth.md` § 11.
- **Production secrets** (`DATABASE_URL`, `SESSION_JWT_PRIVATE_KEY`, the R2
  credentials, the two PII keys) are set out-of-band as Worker secrets with `wrangler secret put`
  and are never committed. The checked-in `wrangler.jsonc` files hold only
  non-secret vars.
- **The dev-login endpoints** (`/api/auth/dev-login`, `/api/auth/e2e-login`) are
  gated to `NODE_ENV` development/test *and* `NEXT_PUBLIC_DEV_LOGIN=true`; they return 404
  otherwise. The BFF route they call (`/api/v1/system/dev`) has its own gate —
  system auth, and a 404 unless `VOXPOP_LOCAL_DEV` is set — so neither side
  trusts the other's guard, and production's admin allowlist has never heard of
  the synthetic dev identities.
