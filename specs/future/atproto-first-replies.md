---
status: design
last_validated: 2026-12-20
---

# Atproto first, phone as the fallback

> **Status: design (2026-12-20).** Nothing here is built. Raised with the handle
> URL change: "we could decide to make ATProto the default for replies and fall
> back to sms. We just need to think about inbound phone calls and how a replier
> might verify their phone number from calls." Builds on
> [`replier-atproto-identity.md`](replier-atproto-identity.md), whose § 3.2
> (the phone number goes when the handle arrives) applies here unchanged.

## 1. Where things stand

A replier proves who they are one of three ways today, and only two of them
prove anything:

| Channel | How the replier is identified | Proven? |
|---|---|---|
| Web prompt page, embed | The gate in `apps/public/src/components/public/AuthGate.tsx` opens on the dialpad (phone + SMS code). "Use an atproto handle instead" is the second choice. | Yes: SMS code, or atproto OAuth |
| Inbound call | `resolveCallerUid` in `apps/telephony/src/lib/ivr-service.ts` sends the `From` number to `POST /system/users/by-phone` | **No** |

The call row is the problem. `ensureUserForPhone` hands back the same uid the
SMS gate mints for that number, on purpose, so a call and a web reply from one
person are one person. But `From` is caller ID, and caller ID can be spoofed. A
call that claims a number lands in the creator's inbox under the identity of
whoever verified that number on the web, with nothing to say it was never
checked. Today the damage is bounded: the caller gets no session, no data and
no access, only a voicemail filed under someone else's name. It grows with
everything that trusts the person record, such as People, the CRM notes, and
§ 3.2's "this person is @alice" once a phone is linked to an atproto account.

## 2. Atproto first on the web

**Flip the gate's order.** It opens on "Reply as your atproto account" with the
handle field, and "No account? Use your phone number" sits one tap below it.
Both stay. Nothing changes in what each path proves or mints.

Why first:

- A reply made as an atproto account carries a public identity the replier
  owns and the creator can see and follow (`replier-atproto-identity.md` § 3.3).
  A phone reply carries a private number the creator is never shown beside a
  handle.
- It is the one path with no per-reply cost to us: no SMS, no carrier.
- It is the identity the rest of the product is moving to. Creators' URLs are
  their atproto handles as of 2026-12-20.

Why phone stays one tap away:

- Most repliers have no atproto account yet. A gate that leads with something
  they don't have reads as "this isn't for you". The copy has to make the
  fallback obvious, not apologetic.
- The OAuth round trip leaves the page. The recording is staged first, as the
  atproto path already does, but each extra step loses people.

**Remember the last method on the device.** A replier who used their phone last
time sees the dialpad first next time. This is a `localStorage` key, not
account state, because there is no account before the gate.

**Measure before deciding it for good.** Count gate opens, the method chosen and
completions per method, for a few weeks each way. If atproto-first loses
completions, keep it as the default only for visitors arriving from
`bsky.app` or with a remembered atproto sign-in.

## 3. Inbound calls

A phone call cannot do atproto OAuth, so a call always starts as a phone
identity. The question is how much to trust `From`.

### 3.1 Never fail the call

This stays from `resolveCallerUid`: whatever happens with identity, the audio
is kept and reaches the creator. Verification decides **whose** reply it is
filed under, never **whether** it is kept.

### 3.2 Three levels of trust in a number

| Level | What establishes it | What the reply is filed under |
|---|---|---|
| **Verified** | The number passed an SMS code (web gate, or § 3.4), or the call carried STIR/SHAKEN attestation A | The person who owns the number, as today |
| **Attested** | Attestation B or C: the carrier knows the customer but not that they own the number | An unverified caller for the number (below) |
| **Unverified** | No attestation, a failed one, or a forwarded call that lost it | An unverified caller for the number |

An **unverified caller** is a person record keyed by the number but kept apart
from the verified person who holds it. It shows in People with the label
"Caller ID not verified". It merges into the verified person when the number is
verified by any route. If no verified person holds the number, verifying it
makes the unverified caller the person, with its replies.

This changes `POST /system/users/by-phone`. It needs to take the trust level and
mint or return the unverified record instead of the verified uid. Existing
call-made replies stay where they are: they were filed before the distinction
existed, and moving them is a separate decision.

### 3.3 STIR/SHAKEN

Twilio reports the carrier's attestation on an inbound call as `StirVerstat`:
`TN-Validation-Passed-A`, `-B`, `-C`, `TN-Validation-Failed-*` or
`No-TN-Validation`. Only `Passed-A` means the originating carrier vouches that
the caller may use the number.

To check before relying on it:

- **Forwarded calls.** Most creator numbers reach us by call forwarding
  (`ForwardedFrom`, the free tier). Forwarding often drops or downgrades the
  attestation, so the common case may arrive as `No-TN-Validation` whatever the
  caller's carrier said. Log `StirVerstat` on every call for a few weeks before
  designing around it.
- **SIP ingress** (`webhooks-sip.ts`) may not carry it at all.
- **Outside the US and Canada** there is no attestation.

So attestation is a free upgrade when present, never the plan.

### 3.4 Verifying a number from a call

Recommended: **after the call, by text.** Once the recording is saved, send one
SMS to the calling number:

> You left a message for @alice.bsky.social on Vox Pop. Reply YES to confirm it
> was you, or tap to see it: voxpop.audio/c/…

- A YES reply, or opening the link and passing the SMS code there, verifies the
  number. A spoofer never sees the text, so a spoofed call stays unverified.
- The real owner of a spoofed number learns that someone used it, which is the
  right outcome.
- It costs the caller nothing during the call.
- Landlines can't receive it. Those calls stay unverified unless the same
  person verifies on the web later.

Alternatives considered:

- **A code read out or texted during the call, keyed back in.** This proves
  control of the number before hanging up, but adds friction exactly when the
  caller has said their piece and wants to go. It is worth offering only to
  callers who choose "Get replies from the creator" in the IVR.
- **Calling back with a code.** This works for landlines, but costs a call and
  surprises people. Keep it for later, if landline callers turn out to matter.
- **Trusting `From`, as today.** No.

The SMS costs money per call, and texting someone who called is a messaging
relationship with consent rules (TCPA in the US). One transactional message
answering the caller's own action is the defensible case. It must say how to
opt out, honour STOP, and never be followed by marketing.

### 3.5 From a verified phone to an atproto account

A caller whose number is verified can attach an atproto account the same way a
web replier can (`replier-atproto-identity.md` § 3.1 and P2). The link in the
§ 3.4 text is where to offer it: "Have an atproto account? Reply as it next
time." From then on, § 3.2 of that spec applies and the creator sees the handle,
not the number.

## 4. Phases

1. **Log `StirVerstat`** on every inbound call. No behaviour change; it answers
   § 3.3.
2. **Unverified callers** (§ 3.2): the trust parameter on `by-phone`, the
   separate record, the People label and the merge.
3. **Post-call verification text** (§ 3.4), with STOP handling and the
   verification page.
4. **Atproto-first gate** (§ 2), behind the measurement.

Phase 2 is the one that closes a real hole, and it does not depend on § 2.

## 5. Resolved decisions (2026-12-20)

1. **Unverified label:** Yes — separate unverified callers and show
   **"Caller ID not verified"** in People.
2. **Post-call text:** Yes — send one transactional confirmation SMS after
   unverified calls with `STOP`/`START` opt-out handling and a `/c/<token>`
   confirmation page.
3. **Embed:** Prompt page only (`apps/public`) — keep phone first in
   `apps/embed`, remember the last method in `localStorage`, and measure gate
   opens, method switches, and completions before making the flip permanent.

