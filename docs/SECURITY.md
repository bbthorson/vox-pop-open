---
status: active
last_validated: 2026-09-03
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

This policy covers the open-source Vox Pop codebase. For issues specific to the hosted platform at voxpop.audio, please use the same email address.

## Known Design Decisions

- **Audio files are served via short-lived signed URLs** minted by core-api (`GET /api/v1/audio`); direct Firebase Storage reads are denied by storage rules. Completed 2026-05-28 — see `specs/archive/signed-url-migration.md` for the migration history.
- **Firebase API keys** in client-side code are intentionally public. They can only access data according to Firestore/Storage security rules.
- **Dev login endpoint** (`/api/auth/dev-login`) is restricted to emulator mode and returns 404 in production.
