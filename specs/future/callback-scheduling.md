---
status: design
last_validated: 2026-07-16
---

# Spec: Scheduled Callbacks — the escape hatch (design only)

> **Status (2026-06):** Architecture / design only. **No implementation this round.** This is the
> trust anchor for the mobile call-killer ([`mobile-app.md`](./mobile-app.md) § 8):
> the mechanism that lets people route *every* call to async voice while still believing an urgent
> call can happen — without the receiver being the one inconvenienced.

## 1. The promise

A caller who lands in the async system can **propose a time to actually talk**. The receiver accepts
with one tap. At the agreed time, Vox Pop **does the legwork**: it calls the *caller* first,
confirms they're ready, then bridges the *receiver*. The receiver never waits on hold and never
dials. If the receiver declines or cancels, Vox Pop notifies the caller. That asymmetry — the system
absorbs the inconvenience — is the whole point.

## 2. Flow

```
A calls B  →  B has routed calls to Vox Pop
   │
   ▼
Vox Pop greets A: leave a voicemail, and/or propose a callback time
   │
   ├─ A leaves async voice message  (→ existing reply pipeline)
   └─ A proposes time(s) T          (→ new CallbackRequest, state: proposed)
   │
   ▼
B receives the message + proposed time
   ├─ B declines / ignores  → CallbackRequest: declined → notify A (SMS)
   └─ B accepts T           → CallbackRequest: scheduled (enqueue fire at T)
   │
   ▼  (at time T)
Vox Pop calls A → "Ready to talk to B?"
   ├─ A not ready / no-answer → retry policy / mark failed → notify B
   └─ A ready → Vox Pop dials B and bridges A↔B in a conference
   │
   ▼
Call completes → CallbackRequest: completed
```

A time-boxed `allow` screening rule (see [`mobile-app.md`](./mobile-app.md) § 6) is
**auto-inserted** around T so the bridge call to B rings through even under capture-all screening.

## 3. Data model

A new `CallbackRequest` record. **Tier placement** (per [`data-separation.md`](../data-separation.md)
§ 6 placement heuristics): it is *user-authored coordination state*, not derived enrichment, so it is
**canonical, owned by core-api**. The *execution* (outbound dialing, bridging, the fire-at-T timer)
is tier-2 telephony. Core-api owns the record; telephony reads/transitions it over HTTP, the same
contract it already uses for replies and call-forwarding lookups.

```typescript
// packages/shared/types/records.ts (new) — public API contract, so it lives in shared
CallbackRequestRecord {
  id: string
  proposerE164: string          // caller A's number
  proposerName: string | null   // from CNAM / contact resolution
  targetUserId: string          // receiver B (Vox Pop user)
  replyId: string | null        // the async voicemail A left, if any
  proposedTimes: Timestamp[]     // one or more candidate times A offered
  scheduledTime: Timestamp | null // the time B accepted
  state: 'proposed' | 'accepted' | 'scheduled' | 'declined'
       | 'in_progress' | 'completed' | 'canceled' | 'failed'
  timezone: string              // IANA tz used to interpret/display times
  attempts: number              // outbound retry counter
  failureReason: string | null
  taskName: string | null       // Cloud Tasks task id, for cancel/reschedule
  createdAt: Timestamp
  updatedAt: Timestamp
}
```

State machine:

```
proposed ──accept──▶ accepted ──enqueue──▶ scheduled ──(T fires)──▶ in_progress
   │                                            │                        │
   └──decline──▶ declined                       └──cancel──▶ canceled    ├─▶ completed
                                                                          └─▶ failed (retry/exhaust)
```

## 4. Scheduling mechanism — Cloud Tasks (recommended)

**There is no time-based execution anywhere today.** This subsystem introduces the first one.
`functions/` — which held what event/Firestore-trigger work there was (see
[`archive/cloud-functions.md`](../archive/cloud-functions.md)) — was deleted 2026-08-15,
so there is no scheduler *and* no trigger runtime to hang one off. That strengthens the
case for Cloud Tasks below rather than weakening it: whatever this picks is standing up a
new mechanism either way.

Options considered:

| Option | Fit | Why |
|---|---|---|
| **Cloud Tasks (delayed enqueue)** | ✅ Recommended | Per-callback precision: enqueue one task with `scheduleTime = T` when B accepts; the task hits an HTTP handler that triggers the outbound bridge. Native cancel/reschedule via task delete/recreate (store `taskName` on the record). Scales to arbitrary distinct times. |
| **Cloud Scheduler (cron)** | ❌ | Cron-style fixed schedules; you'd poll a "due callbacks" query every minute. Coarser, wasteful, and a polling query is exactly the N+1-ish pattern we avoid. Acceptable only as a fallback sweep. |
| **Firestore TTL** | ❌ | Deletes documents at a time; not a callback/execution primitive. |

**Recommendation:** Cloud Tasks for the precise fire-at-T, with an optional low-frequency Cloud
Scheduler **sweep** as a safety net to catch tasks that failed to enqueue (reconcile `scheduled`
records whose `scheduledTime` has passed without an `in_progress` transition).

Enqueue happens when B accepts; the task targets an authenticated HTTP endpoint on
**`apps/telephony/`** (it owns Twilio). Store `taskName` so accept→reschedule and cancel can
delete/recreate the task.

## 5. Outbound calling + bridging

Lives in **`apps/telephony/`**, reusing the existing Twilio adapter
(`apps/telephony/src/lib/adapters/twilio.ts`) and the outbound-call precedent already used for
forwarding **verification** calls.

- At T, the Cloud Task calls telephony → telephony places an **outbound call to A** with a TwiML
  prompt ("Ready to talk to B? Press 1.").
- On confirmation, telephony **dials B into a conference** and **bridges** A↔B (Twilio
  `<Conference>` / `<Dial>` bridge). Auto-insert the time-boxed `allow` screening rule first so B's
  device rings through.
- All canonical state transitions (`in_progress` → `completed`/`failed`) are written back to core-api
  over HTTP via system-auth, mirroring `POST /api/v1/system/replies`.

## 6. Edge cases & policy

- **A no-answer / not ready at T** — retry policy (e.g. 2 retries at +2min), then `failed` + notify
  B. `attempts` counter bounds it.
- **B unavailable when bridged** — fall back to "we couldn't reach B; leave another message" or offer
  reschedule.
- **Timezones** — store `timezone`; always display proposed/scheduled times in each party's local
  tz. The IVR time-proposal UX needs a constrained input (named slots, not free dictation) to avoid
  ambiguous parsing.
- **Reschedule** — delete the existing Cloud Task, recreate at the new time, keep the record.
- **Abuse / rate-limits** — cap proposals per A→B pair; reuse the Firestore-backed rate-limit presets
  (`sensitive` / `hourly`). A scheduled outbound call is a spam/cost vector; gate it.
- **Cost** — every callback is up to three Twilio legs (call A, call B, conference). This is a strong
  candidate for a **paid feature gate** (see [`docs/feature-gates.md`](../../docs/feature-gates.md)).
- **Cancellation window** — B (or A) can cancel up to T; cancel deletes the task and notifies the
  other party.

## 7. Why design-only this round

The data model touches canonical records, the scheduler is a brand-new infrastructure primitive
(first time-based execution in the stack), and the bridging is real Twilio orchestration with cost
and abuse surface. It deserves its own implementation pass *after* the Phase-1 missed-call slice and
the allowlist model prove the consumer product. Capturing the architecture now keeps those earlier
builds from foreclosing it (e.g. the `ScreeningRule.source: 'callback'` provenance and the
auto-insert hook are designed in from the start).

## 8. Open questions

- IVR UX for proposing a time by voice/keypad without ambiguous parsing — named slots vs. DTMF
  menus vs. a follow-up link to pick a time in-app.
- Do we let A propose, or does B always counter-offer from their own availability (calendar
  integration is a much bigger surface)?
- Conference vs. simple `<Dial>` bridge — recording/transcribing the live call (consent + storage).
- Paid-gate shape: per-callback metered vs. included-in-tier.
