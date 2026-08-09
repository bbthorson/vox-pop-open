# @vox-pop/telephony

Vox Pop telephony service — tier-2 backend that owns Twilio integration.

## Scope

Per [`specs/data-separation.md`](../../specs/data-separation.md) § 5,
telephony is a **tier-2 service**: it owns one concern (Twilio /
phone integration) and persists canonical state by HTTP-calling
core-api. It is **proprietary** (private monorepo only — not part of
the `apps/core-api/` + `packages/{core,shared}` open-source carve-out).

Owned concerns (post PR-E4):

- **Twilio Carrier Insights** — line-type lookup, carrier identification
- **Twilio number provisioning** — dedicated-number paid tier
- **SIP webhook routing** — inbound voice + DTMF + recording-complete
- **IVR verification calls** — out-of-band test calls to confirm forwarding
- **User-facing setup/verify endpoints** — `GET|POST|DELETE
  /users/me/call-forwarding`, `POST /users/me/call-forwarding/verify`, and
  `GET /users/me/call-forwarding/instructions`. Browser/mobile call these
  for the user-driven flow. The instructions route re-derives the carrier
  dial codes from a stored config: the POST returns them once at setup and
  nothing persists them, so without it a returning user has no way to see
  the codes again.

NOT owned:

- **Canonical call-forwarding data** — lives in core-api at
  `users/{uid}/private_data/call_forwarding`. PR-E1 added the data
  endpoints. Telephony reads/writes it via HTTP only.
- **Firebase Admin** — banned at the ESLint level (`eslint.config.mjs`)
  so telephony can't accidentally couple to Firestore.

## Status (PR-E2)

**Scaffold only.** Hono app boots and responds to `/health`. No real
endpoints yet. PR-E3 moves the IVR business logic out of
`apps/web/src/services/ivr/`. PR-E4 moves the SIP webhook + user-facing
routes and retires the apps/web parity.

## Local dev

```bash
npm install
npm run dev -w @vox-pop/telephony
# → telephony listening on http://localhost:8080
```

Conflicts with apps/core-api on port 8080 — start one at a time, or
override with `PORT=8081 npm run dev -w @vox-pop/telephony`.

## Test / typecheck / build

```bash
npm run typecheck -w @vox-pop/telephony
npm run test       -w @vox-pop/telephony
npm run build      -w @vox-pop/telephony
```

## Deploy

Firebase App Hosting. **Manual ops steps required before this can
deploy** — see comments in [`apphosting.yaml`](apphosting.yaml):

1. Create the App Hosting backend in the Firebase console
   (`project → App Hosting → Create backend`); source = this repo,
   source dir = `apps/telephony`, branch tracking = `master`.
2. Before PR-E3 lands: add Twilio secrets to Secret Manager
   (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`)
   and uncomment the corresponding entries in `apphosting.yaml`.
3. Before PR-E4 lands: re-provision Twilio's webhook URLs in the
   Twilio console to point at the new telephony deployment instead
   of apps/web's origin.

## Architecture

```
                  Twilio (SIP webhooks)
                          ↓
                  apps/telephony   ←→   apps/web (dashboard browser/mobile UI)
                          ↓                  ↓
                          └──── HTTP ────────┘
                                  ↓
                          apps/core-api  (canonical user data,
                                          incl. call_forwarding)
```

Telephony is "dumb" by design — it knows about phones and Twilio. It
knows nothing about the user data model beyond what it reads/writes
through core-api's HTTP API.
