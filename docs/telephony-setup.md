# Telephony setup — pointing a phone at Vox Pop voicemail

> **Feature gate:** setting up phone ingress requires a `creator_pro` account.
> `POST /users/me/call-forwarding` and its `/verify` companion return 403
> `TIER_REQUIRED` for free accounts — **both** the shared-number and dedicated-number
> paths, because per-minute PSTN and per-call Lookup charges apply either way. Reading and
> deleting an existing config stay open. See [`docs/feature-gates.md`](feature-gates.md).

How a phone call becomes a reply in a creator's inbox, and what you configure to
make it happen. The inbound path is wired end-to-end as of PR-E4 (Twilio calls
telephony directly, authenticated by request signature); see **Deploy
prerequisites** for the two things ops must set before a real call works.

---

> ## ⚠️ Two different things are called "tier" on this page
>
> - **Account tier** — `free` / `creator_pro`, the plan the creator pays for. This is what the gate checks.
> - **Record tier** — the `tier: 'free' | 'paid'` field on `CallForwardingConfig` and in the setup request body. It means **shared number vs dedicated number** and says nothing about billing.
>
> Both flows below need a `creator_pro` **account**. The headings distinguish them by
> *number* — shared vs dedicated — which is the distinction that actually varies.

## The intended end-to-end flow (shared number — "forward my phone")

This is the model the code targets. The **shared** path uses one Vox Pop Twilio
number (the `TWILIO_PHONE_NUMBER` secret, written `<TWILIO_PHONE_NUMBER>` below) that many creators
forward their personal line to; the caller's original number rides along as
Twilio's `ForwardedFrom`, and that's how one shared number fans out to the right
inbox. It sends `tier: 'free'` in the setup body — the record tier, not the plan.

1. **Creator registers their number in the app.** Settings → call-forwarding
   (the `CallForwardingSetup` flow) posts to the telephony service
   `POST /users/me/call-forwarding` with `tier: 'free'` and their cell number.
   This persists the forwarding config and builds the reverse index that
   `findUserByForwardedPhone(<cell>)` reads (`forwarding.ts`).
   *(This flow needs `NEXT_PUBLIC_TELEPHONY_BASE_URL`, set 2026-07-24 — takes
   effect on the next inbox App Hosting build.)*

2. **Creator turns on conditional call forwarding at their carrier** — forward
   **when busy / unanswered** to `<TWILIO_PHONE_NUMBER>`. On most US carriers this is an
   MMI code dialed once from the phone (examples below), or a toggle in the
   phone's Call Forwarding settings.

3. **A caller dials the creator's cell, it goes unanswered**, and the carrier
   forwards the leg to `<TWILIO_PHONE_NUMBER>`. The carrier includes the originally
   dialed number in the SIP diversion header, which Twilio surfaces as
   `ForwardedFrom = <creator's cell>`.

4. **Twilio invokes its configured Voice webhook** → the Vox Pop telephony IVR.
   `resolveUserFromCall` reads `ForwardedFrom`, maps it via
   `findUserByForwardedPhone` to the creator's uid, fetches their voicemail
   routing, and plays their **default prompt's audio as the greeting**.

5. **The caller leaves a message.** On recording-complete the IVR pulls the
   audio from Twilio, uploads it to Antiphony, and writes it as a **reply post
   hung off that prompt** — which is exactly what surfaces in the creator's
   inbox. First-time callers also get an SMS invite.

**The dedicated-number path** (`tier: 'paid'` in the setup body) is the same picture with
one difference: the creator gets their own Twilio number (no forwarding, no
`ForwardedFrom`); callers dial it directly and `findUserByDedicatedNumber(Called)` resolves
the creator. Note this path is **also** behind the `TELEPHONY_DEDICATED_NUMBERS_ENABLED`
kill-switch, which is off — so it currently 503s even for a paying account.

### Carrier call-forwarding codes (shared number, step 2)

Dial once from the creator's phone. These are the common US GSM codes; they vary
by carrier, so confirm with the specific carrier:

- **Forward on no-answer:** `*61*<TWILIO_PHONE_NUMBER>#`
- **Forward on busy:** `*67*<TWILIO_PHONE_NUMBER>#`
- **Forward when unreachable:** `*62*<TWILIO_PHONE_NUMBER>#`
- **Cancel all conditional forwarding:** `##002#`

> Caveat: the free tier depends on the carrier passing `ForwardedFrom`. Some
> carriers (and some VoIP lines) drop the diversion header — the IVR's
> verify-callback explicitly handles that case with "Call forwarding header not
> detected." A creator whose carrier strips it needs the paid dedicated-number
> tier instead.

---

## Twilio console configuration

On the `<TWILIO_PHONE_NUMBER>` number in the Twilio console → **Voice & Fax**:

- **A call comes in:** Webhook, **HTTP POST**, pointed at
  `https://telephony.voxpop.audio/webhooks/sip`.
- Leave the status-callback fields default; the IVR drives the rest of the call
  via the TwiML it returns (the gather/record callbacks are relative and resolve
  against that same host).

## Geo permissions — the fraud control, in two layers

Two paths in this service send billed traffic to a number **somebody else
chose**:

- `POST /users/me/call-forwarding/verify` places an outbound PSTN call to the
  number in the setup form.
- The IVR sends an invite SMS to whoever just called in.

Unrestricted by destination, that is the standard shape of **international
revenue-share fraud** (IRSF): an attacker controls a premium-rate range in a
high-tariff country, points our outbound leg at it, and takes a cut of every
minute or message we are billed for. It needs no bug — the feature working
exactly as designed is the exploit — which is why the defence is a destination
allowlist rather than input validation.

**1. Twilio Geo Permissions (the one that holds).** Console → Voice → Geo
Permissions, and again under Messaging. Enable only the countries you serve;
everything else is refused at the carrier, so it covers every path out of the
account including ones added to this repo later. Do this even if you never touch
layer 2.

**2. `TELEPHONY_ALLOWED_CALLING_CODES` (the one that explains itself).** A
comma-separated list of E.164 calling codes in `apps/telephony/wrangler.jsonc`,
defaulting to `1` (NANP) when unset — deliberately a value rather than
"everything", because an unset variable on a service that spends money per
destination must not mean *any destination on earth*. It fails the request
before the Twilio API call, so an attempt costs nothing, lands in our logs with
the number that was tried, and shows the user a clear refusal instead of a
Twilio error code. See `apps/telephony/src/lib/geo-permissions.ts`.

Neither replaces the other. Adding a country means changing both.

## Rate limits

Every route in this service spends money — a billed Twilio Lookup, a recurring
number purchase, an outbound PSTN call, an SMS — and until the 2026-09 launch
audit none of them was rate limited. They are now, via the BFF's shared counter
(`POST /api/v1/system/rate-limit/check`), because a Worker has no shared memory
between isolates and an in-process counter would limit nothing.

| Route | Preset | Keyed by |
| --- | --- | --- |
| `GET /users/me/call-forwarding`, `/instructions` | 60/min | viewer uid |
| `DELETE /users/me/call-forwarding` | 10/15min | viewer uid |
| `POST /users/me/call-forwarding` | 5/hour | viewer uid |
| `POST /users/me/call-forwarding/verify` | 5/hour | viewer uid |
| `GET /users/me/phone-lookup` | 20/hour | viewer uid |
| `POST /webhooks/sip/record` | 20/hour | calling number |

The checks **fail open**: a BFF that is down must not take the inbound call path
with it. A caller who cannot leave a voicemail because a rate-limit *check*
failed has lost something real; an unlimited window during an outage is a cost
risk bounded by the outage.

## Deploy prerequisites

Three things ops must set (the code path itself is done as of PR-E4). Items 1–2
are for a real inbound **call** to complete; item 3 is for the dashboard's
**Settings → call-forwarding setup UI** to reach the service at all:

1. **`TELEPHONY_PUBLIC_BASE_URL` on the Cloud Run service** = its own public
   origin, `https://telephony.voxpop.audio`. Required for the
   webhook URLs telephony hands Twilio out-of-band (the verify-callback during
   forwarding setup, and a dedicated number's voice URL); it also pins the URL
   the signature check reconstructs. Set once:

   ```bash
   gcloud run services update vox-pop-telephony \
     --project vox-pop-simple --region us-east4 \
     --update-env-vars TELEPHONY_PUBLIC_BASE_URL=https://telephony.voxpop.audio
   # ^ historical: telephony now runs as a Cloudflare Worker. This value lives in
   #   apps/telephony/wrangler.jsonc and ships with `wrangler deploy`, not gcloud.
   ```

2. **The Twilio console webhook** pointed at `/webhooks/sip` (above).

3. **`ALLOWED_ORIGINS` on the Cloud Run service** = the dashboard origins allowed
   to make browser-direct calls. The `CallForwardingSetup` component calls
   telephony **cross-origin** (`authenticatedApi.telephony` → the
   `NEXT_PUBLIC_TELEPHONY_BASE_URL` host), so telephony's CORS allowlist must
   include the dashboard origin (`https://inbox.voxpop.audio`). **When unset,
   `parseAllowedOrigins()` falls back to `http://localhost:9002` only** — the
   production origin is not on it, so the browser's CORS preflight to
   `/users/me/call-forwarding` is rejected and the Settings UI shows a bare
   **"Failed to fetch"** (a network/CORS error, distinct from a 404). Mirror the
   BFF's `ALLOWED_ORIGINS` (set on the `vox-pop-api` Cloud Run service; read it
   with `gcloud run services describe`). Because the value contains commas,
   use a gcloud alternate delimiter (`^##^`) so it isn't split into separate
   vars:

   ```bash
   gcloud run services update vox-pop-telephony \
     --project vox-pop-simple --region us-east4 \
     --update-env-vars "^##^ALLOWED_ORIGINS=https://voxpop.audio,https://inbox.voxpop.audio,https://voxpop.phonicfactory.com,https://vox-pop--vox-pop-simple.us-east4.hosted.app,http://localhost:9002,http://localhost:5173"
   ```

   Confirm what the service currently has (empty output ⇒ unset ⇒ the
   localhost-only fallback is in effect):

   ```bash
   gcloud run services describe vox-pop-telephony \
     --project vox-pop-simple --region us-east4 \
     --format="value(spec.template.spec.containers[0].env)" | tr ',' '\n' | grep -i ALLOWED_ORIGINS
   ```

   Or reproduce the failing preflight directly — a healthy response echoes
   `access-control-allow-origin: https://inbox.voxpop.audio`; its absence is the
   confirmed root cause:

   ```bash
   curl -i -X OPTIONS \
     -H "Origin: https://inbox.voxpop.audio" \
     -H "Access-Control-Request-Method: GET" \
     -H "Access-Control-Request-Headers: authorization" \
     https://telephony.voxpop.audio/users/me/call-forwarding
   ```

## How authentication works (PR-E4)

Twilio can't present our internal system-auth bearer, so the SIP routes
authenticate by **request signature** instead: `requireTwilioSignature`
(`middleware/twilio-signature.ts`) recomputes the `X-Twilio-Signature` HMAC with
the `TWILIO_AUTH_TOKEN` secret and rejects any mismatch — that's what keeps this
public endpoint from accepting a forged voicemail. The signature covers the exact
public URL, so `TELEPHONY_PUBLIC_BASE_URL` (or, if unset, the forwarded
`Host`/`X-Forwarded-Proto` headers) must reflect the URL Twilio actually called.
