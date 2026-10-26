---
status: active
last_validated: 2026-10-23
---

# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in Vox Pop, please report it responsibly. **Do not open a public GitHub issue.**

Email: **security@voxpop.audio**

Please include:

- Description of the vulnerability
- Steps to reproduce
- Potential impact
- Suggested fix (if any)

I'll acknowledge receipt within 48 hours and aim to provide a fix or mitigation plan within 7 days.

## Scope

This policy covers the **Vox Pop application codebase in this repository** — the
BFF (`apps/vox-pop-api`), the web/public/embed/mobile clients, and the
telephony adapter (`apps/telephony`). For issues specific to the hosted service
at voxpop.audio, use the same email address.

Vox Pop is built on the **Antiphony platform** (`api.antiphony.dev`), which
owns the canonical audio posts, replies, and blobs, and the audio-processing
pipeline. Vulnerabilities in the platform layer itself — the atproto lexicon,
audio storage, transcription — belong to the separate
[`bbthorson/antiphony`](https://github.com/bbthorson/antiphony) repo, not here.
When in doubt, report to the address above and we'll route it.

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
- **Input validation:** every API boundary and every database read is validated
  with Zod (no raw casts, no `any`). Custom ESLint rules enforce the response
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
- **Contact PII (phone number, email): exposure fixed 2026-10-23; `users`
  columns encrypted at rest 2026-10-23; not yet closed.** Reviewed 2026-10-15.
  *Exposure:* a creator no longer receives a replier's phone number or email
  beside a public identity: when the replier has a handle, both are omitted
  server-side from `GET /api/v1/people` and from the composed reply reads,
  through the one check in `apps/vox-pop-api/src/lib/contact-pii.ts`, which also
  makes the owner's view of a replier an allowlist of the public profile fields.
  Phone-only contacts (no handle) are unchanged. *At rest:* `users.phone_number`
  and `users.email` are gone (`migrations/0015_users_contact_pii_encrypted.sql`);
  each value is a keyed blind index (HMAC-SHA-256) for lookups plus AES-256-GCM
  ciphertext bound to its uid, under keys held only in Worker secrets
  (`PII_ENCRYPTION_KEYS`, `PII_BLIND_INDEX_KEY`; scheme in
  `apps/vox-pop-api/src/lib/pii-crypto.ts`). This protects a dump, a backup, a
  copied branch or an injected `SELECT`; it does not protect against a
  compromised Worker, which holds the keys. *Still open:* the org billing and
  invite emails and the user's own call-forwarding number are still plaintext;
  the scheme has not had an applied-cryptography review; and backups and
  branches taken before migration 0015 must be purged before real users are
  onboarded. Plan: `specs/drafts/relationship-prompt-depth.md` § 11.
- **Production secrets** (`DATABASE_URL`, `SESSION_JWT_PRIVATE_KEY`, the R2
  credentials, the two PII keys) are set out-of-band as Worker secrets with `wrangler secret put`
  and are never committed. The checked-in `wrangler.jsonc` files hold only
  non-secret vars.
- **The dev-login endpoints** (`/api/auth/dev-login`, `/api/auth/e2e-login`) are
  gated to `NODE_ENV` development/test *and* emulator mode; they return 404
  otherwise. The BFF enforces the same gate independently, so neither side
  trusts the other's guard, and production's admin allowlist has never heard of
  the synthetic dev identities.
