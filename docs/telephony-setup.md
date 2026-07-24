# Telephony setup — pointing a phone at Vox Pop voicemail

How a phone call becomes a reply in a creator's inbox, and what you configure to
make it happen. The inbound path is wired end-to-end as of PR-E4 (Twilio calls
telephony directly, authenticated by request signature); see **Deploy
prerequisites** for the two things ops must set before a real call works.

---

## The intended end-to-end flow (free tier — "forward my phone")

This is the model the code targets. "Free tier" = one **shared** Vox Pop Twilio
number (`TWILIO_PHONE_NUMBER`, currently `+12628103616`) that many creators
forward their personal line to; the caller's original number rides along as
Twilio's `ForwardedFrom`, and that's how one shared number fans out to the right
inbox.

1. **Creator registers their number in the app.** Settings → call-forwarding
   (the `CallForwardingSetup` flow) posts to the telephony service
   `POST /users/me/call-forwarding` with `tier: 'free'` and their cell number.
   This persists the forwarding config and builds the reverse index that
   `findUserByForwardedPhone(<cell>)` reads (`forwarding.ts`).
   *(This flow needs `NEXT_PUBLIC_TELEPHONY_BASE_URL`, set 2026-07-24 — takes
   effect on the next inbox App Hosting build.)*

2. **Creator turns on conditional call forwarding at their carrier** — forward
   **when busy / unanswered** to `+12628103616`. On most US carriers this is an
   MMI code dialed once from the phone (examples below), or a toggle in the
   phone's Call Forwarding settings.

3. **A caller dials the creator's cell, it goes unanswered**, and the carrier
   forwards the leg to `+12628103616`. The carrier includes the originally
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

**Paid tier** is the same picture with one difference: the creator gets a
**dedicated** Twilio number (no forwarding, no `ForwardedFrom`); callers dial it
directly and `findUserByDedicatedNumber(Called)` resolves the creator.

### Carrier call-forwarding codes (free tier, step 2)

Dial once from the creator's phone. These are the common US GSM codes; they vary
by carrier, so confirm with the specific carrier:

- **Forward on no-answer:** `*61*+12628103616#`
- **Forward on busy:** `*67*+12628103616#`
- **Forward when unreachable:** `*62*+12628103616#`
- **Cancel all conditional forwarding:** `##002#`

> Caveat: the free tier depends on the carrier passing `ForwardedFrom`. Some
> carriers (and some VoIP lines) drop the diversion header — the IVR's
> verify-callback explicitly handles that case with "Call forwarding header not
> detected." A creator whose carrier strips it needs the paid dedicated-number
> tier instead.

---

## Twilio console configuration

On the `+12628103616` number in the Twilio console → **Voice & Fax**:

- **A call comes in:** Webhook, **HTTP POST**, pointed at
  `https://vox-pop-telephony-sfvude7xuq-uk.a.run.app/webhooks/sip`.
- Leave the status-callback fields default; the IVR drives the rest of the call
  via the TwiML it returns (the gather/record callbacks are relative and resolve
  against that same host).

## Deploy prerequisites

Two things ops must set for a real call to complete (the code path itself is
done as of PR-E4):

1. **`TELEPHONY_PUBLIC_BASE_URL` on the Cloud Run service** = its own public
   origin, `https://vox-pop-telephony-sfvude7xuq-uk.a.run.app`. Required for the
   webhook URLs telephony hands Twilio out-of-band (the verify-callback during
   forwarding setup, and a dedicated number's voice URL); it also pins the URL
   the signature check reconstructs. Set once:

   ```bash
   gcloud run services update vox-pop-telephony \
     --project vox-pop-simple --region us-east4 \
     --update-env-vars TELEPHONY_PUBLIC_BASE_URL=https://vox-pop-telephony-sfvude7xuq-uk.a.run.app
   ```

2. **The Twilio console webhook** pointed at `/webhooks/sip` (above).

## How authentication works (PR-E4)

Twilio can't present our internal system-auth bearer, so the SIP routes
authenticate by **request signature** instead: `requireTwilioSignature`
(`middleware/twilio-signature.ts`) recomputes the `X-Twilio-Signature` HMAC with
the `TWILIO_AUTH_TOKEN` secret and rejects any mismatch — that's what keeps this
public endpoint from accepting a forged voicemail. The signature covers the exact
public URL, so `TELEPHONY_PUBLIC_BASE_URL` (or, if unset, the forwarded
`Host`/`X-Forwarded-Proto` headers) must reflect the URL Twilio actually called.
