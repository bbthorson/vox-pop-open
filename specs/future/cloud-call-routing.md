---
status: design
last_validated: 2026-07-21
---

# Spec: Cloud Call Routing — CFU-to-cloud capture-all + cloud identity (design only)

> **Status (2026-07-21):** Architecture / design only. **No implementation this round.** This is an
> **alternative capture-all design** for the mobile call-killer
> ([`mobile-app.md`](./mobile-app.md) § 2), motivated by a finding that undercut the original
> capture-all mechanism (§ 1 below). Where `mobile-app.md` § 2 Phase 2 routes screened calls by
> composing native `CallScreeningService` reject **+** carrier conditional forwarding, this doc
> describes the **unconditional-forward-to-cloud** model: every call lands on Vox Pop first, and
> approved callers are bridged back to the device **over IP**. It also captures the "Vox Pop as a
> SIP / voice-identity provider" idea (§ 4) and its AT-Proto identity binding (§ 5).
>
> **Bottom line up front:** the entire UX ships on **CPaaS internal identity + the native-dialer
> `PhoneAccount` path + a DID-bound `sip:` alias**, with **no self-hosted SIP infrastructure and no
> telecom regulatory surface**. Becoming a real, externally-reachable SIP/voice provider is the
> [`mobile-app.md`](./mobile-app.md) § 11 north star — designed *toward*, not built first.

---

## 1. Why this exists — the reject→forward path is carrier-fragile

`mobile-app.md` § 2 Phase 2 (capture-all) bets on composition: native screening declines an unwanted
call with `setRejectCall(true)`, and the **same conditional carrier forwarding** from Phase 1
(forward-on-busy / no-answer) is expected to carry the declined call into the § 2.0 pipeline.

A deep-dive on the carrier/IMS behavior (2026-07) concluded, with reasonable confidence, that **this
composition is unreliable**. The governing detail is which SIP response the device/carrier emits on a
local decline:

- **`SIP 486 Busy Here`** is endpoint-scoped → the network may then apply Call-Forward-Busy (CFB).
- **`SIP 603 Decline`** (and the FCC-era `603+`) is a **global** 6xx → the network treats the user
  as unavailable *everywhere* and tears the call down, **bypassing conditional forwarding.**

Whether a decline surfaces as 486 or 603 is decided by the carrier's Carrier-Config bundle, **not**
by whether the app or the user triggered it — so reject→CFB works on some carrier/device
combinations and silently fails on others. Two consequences frame this doc:

1. **Phase 1 stays solid.** A *genuine* unanswered ring-out → network no-reply timer → **CFNRy** is
   the well-behaved path. The `mobile-app.md` Phase-1 gate (rewrite *missed* calls only) is on firm
   ground and is unaffected by this doc.
2. **Capture-all needs a mechanism we control.** Rather than depend on an unknowable carrier
   behavior, route **every** call through Vox Pop via **unconditional forwarding (CFU)** and make
   *ringing approved calls* an engineering problem we own. That is this design.

> The reject→forward path isn't deleted — under CFU it's simply unnecessary. We trade a
> carrier-controlled unknown for infrastructure we build and can test.

---

## 2. The model — CFU to cloud, bridge approved calls over IP

```
Caller dials user's real number
   │
   ▼  (user has set CFU: **21*<vox-pop-number>#)
Carrier diverts EVERY call → Vox Pop number/trunk (Twilio, via apps/telephony)
   │
   ▼
apps/telephony answers; resolves caller # against the allowlist (screening rules)
   │
   ├─ APPROVED ──▶ ring the user OVER IP (native dialer, § 3) ──▶ bridge PSTN caller ↔ device
   │                    │
   │                    └─ user doesn't answer ──▶ owner's prompt greets → voicemail reply post
   │
   └─ NOT APPROVED ─▶ owner's live prompt greets → recording becomes an Antiphony reply post
                          (the § 2.0 pipeline that already ships)
```

This is the standard **hosted-PBX / "your number lives in the cloud"** pattern (Google Voice,
OpenPhone, Sideline, Dialpad). Properties relative to the conditional-forwarding model:

- **Eliminates the reject→CFB question entirely** (§ 1). Capture reliability becomes *our* push/VoIP
  stack, not carrier SIP mapping.
- **Kills the voicemail race condition.** With CFU the carrier switch fully hands off the call, so
  there's no carrier voicemail competing to reclaim an unanswered forward. Voicemail is
  unambiguously ours.
- **Identity is preserved.** The caller's number still resolves to the same uid Firebase phone-auth
  would mint (`mobile-app.md` § 2.0), so voicemail + later on-domain reply remain one identity.

### What it costs (why `mobile-app.md` deferred it)

1. **A real mobile VoIP client with push-wake.** For *incoming* calls the app must behave like a
   phone: an Android `ConnectionService` woken by **high-priority FCM** (you cannot hold a SIP
   registration alive 24/7 through Doze / OEM battery killers), driving a media stack (Twilio Voice
   SDK / WebRTC). **Ringing approved calls becomes our reliability, not the OS's** — the central risk
   of the whole model.
2. **Latency / ringback race on wake.** CFU setup (~1.5–3 s) + FCM wake + register + bridge, all
   while the caller hears ringback. Solvable (pre-warm, keep-alive, ringback management) but it's the
   core engineering problem.
3. **Per-minute cost on *every* call.** Today only *missed* calls hit the pipeline (cheap). CFU
   meters every call as PSTN termination — a real free-tier unit-economics line
   ([`docs/feature-gates.md`](../../docs/feature-gates.md)).
4. **CFU is still user-set, not programmatic.** Same MMI constraint as Phase 1: a Play-Store app
   cannot set forwarding itself (`setCallForwarding` needs `MODIFY_PHONE_STATE` / carrier
   privileges). Setup is a **guided dialer-intent** flow (`ACTION_DIAL`, `#` encoded as `%23`). If
   CFU silently gets unset, calls ring the carrier line normally — a safe failure mode.
5. **Outbound caller-ID** (showing the user's real number on calls they *place*) is a separate,
   harder problem (hosted/verified number). Likely out of scope initially; users will expect
   symmetry eventually.

---

## 3. Receiving the call in Google's native Phone app

The device does **not** need a hand-rolled in-call screen. Android's Telecom framework has three
integration levels; the one that answers "use the stock dialer" is the middle one:

| Level | Mechanism | Who renders the call UI | Fit |
|---|---|---|---|
| Replace the dialer | own `InCallService` | you become the default phone app | ❌ too invasive |
| **Managed provider** | `PhoneAccount` w/ **`CAPABILITY_CALL_PROVIDER`** + `addNewIncomingCall` | **the stock Google Phone app** | ✅ **this** — the Google-Voice model |
| Self-managed | `ConnectionService` w/ `CAPABILITY_SELF_MANAGED` (`MANAGE_OWN_CALLS`) | your own UI | alt: full control, you build the screen |

The **managed-provider** path registers a `PhoneAccount`; when a bridged call arrives we call
`addNewIncomingCall`, and the default `InCallService` (stock dialer) renders it — **native
full-screen ring, lock-screen answer, system call log, Bluetooth / Android Auto, Do Not Disturb** —
for free. `react-native-callkeep` wraps exactly this (ConnectionService on Android, CallKit on iOS)
and is Expo-CNG-compatible (native module; consistent with the CNG decision in `mobile-app.md` § 3).

**What it saves vs. what it doesn't:**

- ✅ Removes the **UI slice** — no custom incoming-call screen; the UX is genuinely native.
- ❌ Does **not** remove the hard slice — the stock dialer is only the *shell*. The audio session is
  still ours (Twilio Voice SDK / WebRTC / SIP), still FCM-woken, still ConnectionService plumbing.
- ⚠️ The user must **enable the "calling account"** once in Settings, and **OEM dialers vary** in how
  faithfully they render third-party `PhoneAccount`s — validate on real devices.

---

## 4. Vox Pop as a "SIP address provider" — two very different ambitions

"SIP provider" hides an enormous range of commitment. Split it:

### (a) Internal routing identity — what we need to ship

Each user has an identity our backend routes calls to. With the **CPaaS SDK model** (Twilio Voice
routes by app identity/token, **not** a publicly dialable URI) you get this **for free**. No SIP
registrar, proxy, SBC, TURN, SRTP, transcoding, or toll-fraud surface — CPaaS absorbs it. **Do not
run self-hosted SIP infrastructure to ship the product.**

### (b) Public / federated SIP addresses — "become a telecom"

Issuing real, externally-reachable `sip:` URIs anyone can dial from any client is a
company-defining move, not a feature. It drags in **E911**, **STIR/SHAKEN attestation as an
originating provider**, number porting, and interconnect — real infrastructure with real regulatory
weight. This is precisely the [`mobile-app.md`](./mobile-app.md) § 11 north star ("infrastructure a
telecom could adopt"), explicitly framed as years-out. Design toward it; don't foreclose it; don't
build it first.

---

## 5. Binding call identity to AT-Proto identity

This is the elegant, on-brand part, and it mostly reuses what Antiphony already has. Users already
carry a **DID** (stable) and a **handle** (`brad.antiphony.dev`, mutable). Three things fall out:

- **The handle namespace maps onto SIP directly.** `sip:brad@antiphony.dev` reuses the *same domain*
  already controlled for handle resolution — atproto handle resolution (DNS / `.well-known`) and SIP
  domain routing both key off a domain we own.
- **Bind routing to the DID, present the handle.** The DID is the stable target (handles rename —
  see the handle-rename history); the handle is the friendly alias. Same canonical/alias split
  atproto already uses, so routing inherits the identity model instead of inventing one.
- **The `aliases` field already fits.** It carries `tel:` / `uid:` / `did:` / `handle:` /
  `mailto:` scheme prefixes today (`mobile-app.md` § 7). Adding a **`sip:` alias** is a tiny,
  in-pattern extension; the discovery directory already resolves `HMAC(e164) → uid`, so carrying a
  routable call-address alongside is coherent.

**Honest caveats.** atproto has **no native voice/call lexicon** — a "call-address" convention is
net-new lexicon design (fine — it's our platform — but not inherited). And this is an
**identity/directory layer on top of** the telephony infra, not a shortcut through it: the DID→`sip:`
mapping is a lookup convenience; the call still rides CPaaS. Full federation (any atproto identity is
voice-reachable from anywhere) collapses back into § 4(b) and its regulatory freight.

---

## 6. Where this sits relative to `mobile-app.md`

- **Phase 1 (missed-call rewrite) is unchanged and unaffected** — it rides the reliable CFNRy path
  and needs none of this.
- **This is a candidate for the capture-all endgame** (`mobile-app.md` § 2 Phase 2), and a
  **better-founded** one than native-screening reject: it swaps a carrier-controlled unknown for
  infrastructure we own. It is also **heavier** — it makes the app a real cloud-PBX with a VoIP media
  stack + push-wake. That heft is why it's a deliberate, on-the-record choice, not a slide.
- **It composes with [`callback-scheduling.md`](./callback-scheduling.md)** — the bridge/outbound
  machinery a scheduled callback needs is the same machinery that bridges an approved live call.

---

## 7. Recommendation

Ship the whole experience — native-dialer ringing, per-user identity, DID-bound routing, a `sip:`
alias — on **CPaaS internal identity (§ 4a) + the managed-`PhoneAccount` native-dialer path (§ 3) +
a DID-bound `sip:` alias (§ 5)**. That delivers cloud capture-all **without one line of self-hosted
SIP infra and without touching a regulator.** Treat **public/federated SIP provisioning (§ 4b)** as
the § 11 north star: keep the identity model (DID-canonical, `sip:` alias) forward-compatible with it
so the eventual jump is additive, not a rewrite.

If/when capture-all is picked up, the first de-risking spike is **not** UI — it's the
**push-wake → bridge latency path** on real devices across carriers (§ 2 cost 1–2), since that, not
the screens, is what determines whether an approved call rings in time.

---

## 8. Decision log

- **2026-07-21:** Doc created. Motivated by the 2026-07 carrier finding that native-screening
  **reject → conditional-forward is carrier-fragile** (SIP 486 vs. global 603 is Carrier-Config
  dependent). CFU-to-cloud + bridge-over-IP is proposed as an alternative capture-all that depends on
  infrastructure we own instead.
- **2026-07-21:** **Native Google dialer via managed `PhoneAccount` (`CAPABILITY_CALL_PROVIDER`)**
  chosen as the receive-UX (the Google-Voice model); removes the in-call UI build but not the VoIP
  media stack / FCM-wake / ConnectionService plumbing. `react-native-callkeep`, Expo-CNG-compatible.
- **2026-07-21:** **SIP-provider ambition split** — internal routing identity (free via CPaaS SDK,
  ships the product) vs. public/federated SIP addresses (E911 / STIR-SHAKEN / interconnect = the
  § 11 north star, years out). No self-hosted SIP infra pre-north-star.
- **2026-07-21:** **Call identity binds to the atproto DID (stable), presents the handle (mutable),
  and is stored as a new `sip:` alias** on the existing `aliases` field — an additive extension, not
  a new identity system.
- **2026-07-21:** Recommendation recorded: ship on CPaaS + native-dialer PhoneAccount + DID `sip:`
  alias; keep forward-compatible with § 11; first spike is the push-wake→bridge latency path, not UI.

---

## 9. Open questions

- **Push-wake reliability across OEMs.** Does high-priority FCM + ConnectionService wake reliably
  under Doze and aggressive OEM battery managers fast enough to win the ringback race? (The make-or-
  break empirical question.)
- **Managed-`PhoneAccount` OEM variance.** How consistently do third-party calling accounts render
  in non-Google OEM dialers, and how much friction is the one-time enable step?
- **CPaaS choice & unit cost.** Twilio Voice SDK vs. Telnyx/Vonage; per-minute economics of metering
  *every* call under CFU, and where the free-tier line lands.
- **CFU-unset detection.** Can the app detect that the user's CFU was cleared (carrier-side) and
  re-prompt, or is it best-effort guided setup only?
- **Emergency calling & CFU interaction.** Confirm CFU never affects 911 origination from the device
  (it shouldn't — outbound is unaffected — but must be verified, and is a safety-critical claim).
- **Outbound caller-ID symmetry** (§ 2 cost 5): when, and at what hosting/verification cost, do we
  let users *place* calls showing their real number?
- **Lexicon shape** for the `sip:` alias / call-address record — align with the people-lexicon naming
  already used by the discovery directory.
