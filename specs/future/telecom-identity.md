---
status: design
last_validated: 2026-08-05
---

# Spec: Telecom Voicemail as an Identity Wedge (design only)

> **Status (2026-08-05):** Architecture / strategy only. **No implementation, no commitment.** This
> doc captures a feasibility assessment — *could this repo eventually serve a telecom's voicemail?* —
> and the strategic thesis that grew out of it. It is the carrier-side sibling of
> [`cloud-call-routing.md`](./cloud-call-routing.md) § 4(b) ("become a telecom") and the concrete
> version of the north star recorded in [`mobile-app.md`](./mobile-app.md) § 11 and
> [`docs/roadmap.md`](../../docs/roadmap.md): *"infrastructure a telecom could adopt to sunset legacy
> voice."*
>
> **Bottom line up front:** **the product is the attestation, the DID is the delivery mechanism, and
> voicemail is the excuse to provision it.** Voicemail is the wedge because it is the one carrier
> service that is universally provisioned, universally disliked, and *technically requires*
> per-subscriber identity — so the identity layer accumulates as a byproduct of shipping something
> people want, rather than as something users are asked to care about.
>
> **Sequencing:** the first customer is an **MVNO**, not a tier-1, and we do **not** operate one
> ourselves (§ 11).
>
> **Confidence note:** § 9 (CPNI), § 10 (prior art), § 11 (MVNO economics), and the payments
> discussion in § 8 rest on regulatory and market facts stated from general knowledge. Every claim
> marked ⚠️ needs independent verification, and the regulatory posture needs telecom counsel before
> anything is committed.

---

## 1. The thesis

Three observations compose:

1. **Phone numbers are bad identifiers, but everyone has one.** They are recycled, portable,
   enumerable, and PII. They are also the only identifier with universal coverage.
2. **Carriers lost identity to the internet.** Email and social login became the identity layer;
   carriers were left operating the dumb pipe underneath.
3. **Carriers are nonetheless still the identity provider of last resort.** SMS 2FA means a carrier
   is the root of trust for account recovery across the entire internet. They do it for free, they
   do it badly, they absorb the SIM-swap liability, and Apple and Google capture the value.

The pitch to a carrier is therefore not *"enter the identity business"* — it is *"charge for the
business you are already in, and stop doing it over SMS."*

**Why voicemail is the wedge.** Every identity play that has failed did so by asking users to care
about identity before delivering anything (§ 10). Voicemail inverts that ordering:

- the carrier already operates it and already pays for it;
- every subscriber already has one, so coverage is 100% on day one with no adoption funnel;
- it is uniformly disliked, so replacing it is a win with almost no political risk internally;
- and replacing it **technically requires** resolving each subscriber to a durable identity.

The identity minting is justified by the feature, not bolted onto it. That is the whole trick.

**The college-email analogy, and its fix.** A carrier-issued identity is like the email address you
got at university: issued rather than chosen, backed by a real institution's verification, and usable
off-platform. College email nonetheless failed as durable identity *because it expired* — which is
exactly why people abandoned it. The atproto DID/PDS split is the first mechanism that lets an issuer
credibly say **"this is yours even after you leave us,"** because the protocol enforces portability
rather than the issuer promising it. No carrier has previously been able to say that about anything
it issues. That promise is the product's moral center and § 8 explains why it is also good business.

---

## 2. Feasibility — what this repo already supports

The telephony tier is closer to carrier-shaped than its consumer framing suggests. Four properties,
all load-bearing:

**The IVR logic does not know Twilio exists.** `apps/telephony/src/lib/types.ts` defines a
provider-agnostic instruction IR (`IvrAction[]` — say / play / gather / record / hangup), and
`lib/adapters/index.ts:4` already declares the seam:

```ts
type SipProvider = 'twilio' | 'plivo' | 'internal';
```

Only `twilio` is implemented, but the ~480 lines of call flow in `lib/ivr-service.ts` emit the IR and
never touch TwiML. A carrier fronting this with FreeSWITCH, Kamailio, or their own SBC writes one
serializer plus one inbound webhook adapter. The `'internal'` arm is the hook for a carrier media
plane (§ 7).

**The routing contract is deliberately channel-neutral.**
`apps/vox-pop-api/src/adapters/inbound/rest/system-voicemail.ts:17` is explicit:

> **This is the contract, not the IVR.** […] the route answers the channel-agnostic question — *"which
> of this user's prompts can a caller reach, and which one do they get by default?"* — and leaves
> every word the caller actually hears to the channel. Nothing in here is Twilio-shaped.

That is exactly the seam a carrier switch needs: dialed number → mailbox + greeting, with no opinion
about media.

**Telephony is hard-decoupled from the datastore.** Firebase Admin is banned at the ESLint level in
`apps/telephony/eslint.config.mjs`, so the service can only reach the BFF over HTTP through a handful
of system endpoints (`/system/users/by-phone`, `/system/voicemail/routing`, `/system/audio/upload`,
`/system/replies`, `/system/users/:uid`). A carrier could reimplement those five behind their own
subscriber store and leave the call-handling service unchanged.

**The write path is idempotent on carrier semantics.** `RecordingSid` keys both the blob upload and
the reply write (`ivr-service.ts` `writeVoicemailReply`), so retried webhooks converge rather than
duplicating a subscriber's message.

**Configuration is already environment-driven.** `apps/telephony/src/lib/config.ts` reads every
origin and credential from env, with deliberate throw-vs-null behavior per variable. Nothing assumes
a particular deployment.

### 2.1 The greeting question — resolved

An earlier draft of this assessment treated "a voicemail must hang off a *prompt*" as a structural
blocker, since the IVR refuses a call outright when the owner has no live prompt:

```ts
// ivr-service.ts, handleIncomingCall
if (!routing.default) {
    return [{ type: 'say', text: 'The user has not set up a voicemail.' }, { type: 'hangup' }];
}
```

That framing was wrong. **A voicemail box has a greeting, even if it is stock — and a greeting is a
prompt.** Auto-provisioning a default prompt with stock audio at subscriber creation satisfies the
model as it stands. (The deleted `inbox_<uid>` convention was this, and the carrier case wants it
back as an auto-provisioned default rather than an owner-configured choice.)

What genuinely survives is narrower and is a **visibility** question, not a data-model one: a prompt
is also a *publishable* object with a public page, oEmbed, and Bluesky sharing. So a subscriber's
stock greeting must be a prompt variant that is **non-publishable** — an auto-provisioned default
should not put a public page on the internet for someone who never asked for one.

> The quota half of this argument is gone. It rested on the free tier being "one live prompt at a
> time, shared across voicemail and the public prompt page" (`mobile-app.md` decision log,
> 2026-07-19) — a limit that was never built and, as of 2026-08-09, is probably being replaced by a
> paid monthly number (see [`docs/feature-gates.md`](../../docs/feature-gates.md)). Note the
> replacement gate lands awkwardly here: the carrier case is *precisely* one where the subscriber's
> number is the carrier's, not a Vox Pop purchase, so a number-based paywall has nothing to charge
> for. Worth resolving before this deployment model goes anywhere.

---

## 3. Deployment model — an instance per carrier, not an operator record

The initial assessment proposed an `OperatorRecord` tenant sitting above `OrganizationRecord`. **That
was the wrong shape.** A carrier will not place subscriber call records in a shared multi-tenant SaaS
alongside a startup's other customers; data residency alone usually forces a dedicated deployment.

An operator is therefore not a record inside one Vox Pop — it is **an instance of Vox Pop**. Most of
the proposed record dissolves once two operators no longer share a database:

| Proposed operator field | Under instance-per-carrier |
|---|---|
| Numbering plan | Unnecessary — every number in the deployment belongs to the one operator, so the existing flat `findUserByDedicatedNumber` lookup is correct |
| Retention / residency / lawful intercept | Deployment configuration — which is the only place residency was ever satisfiable |
| Billing inversion | Unnecessary — disable Stripe; the `tier` enums go unused rather than needing a new axis |
| Branding | Still needed, but as env vars, not schema. `VOXPOP_GREETING` is a const at `ivr-service.ts:50`, and the sign-off string is hardcoded beside it |

`OrganizationRecord` (`packages/shared/types/records.ts:599`) keeps its current meaning inside a
carrier deployment — a carrier's *business* customers still want shared department mailboxes and hunt
groups, which is roughly what it already models. Nothing is displaced; the operator concept moves
from the schema to the deploy.

The residual cost is ordinary enterprise cost: N deployments to upgrade, version skew, and the
discipline that every new feature must be config-driven rather than assuming `voxpop.fm`.

### 3.1 Theirs or ours — it is four decisions, not one

"Would an MVNO run their own stack or use ours?" decomposes into four independent choices, and this
repo has already made two of them in opposite directions. Answering it as one question is how you end
up either giving away the business or proposing something a carrier's procurement will refuse.

| Layer | Whose | Why |
|---|---|---|
| **Vox Pop app layer** (BFF + clients) | **Theirs** — a dedicated instance | Already decided in § 3. Subscriber call records do not go in shared multi-tenant SaaS; residency alone forces it. |
| **Antiphony** (canonical audio + tenancy) | **Either, technically. Theirs in practice.** | It is genuinely multi-tenant already — `originAppId` is derived from the service token, never the request, and blobs are tenancy-scoped — so "be a tenant of ours" works *today* with no new code. But the same residency argument that forces a dedicated app layer applies to the audio, which is the more sensitive half. Being MIT and public makes "theirs" cheap. |
| **PDS** | **Probably neither, at first** | See § 5.1: minting DIDs and running a PDS are different projects. A carrier can be an identity authority — issue DIDs, serve handles via DNS, attest phone control — with no MST, firehose, or OAuth server. And § 5.5 argues the right flow is *match and attest*, not mint, in which case subscribers keep whatever PDS they already have. **"They'd set up a PDS" is the assumption most worth challenging.** |
| **Telephony connector** | **Theirs** | They already operate the network; they point SIP at their own instance. |

**What must stay ours is not a layer — it is the attestation service and the schema** (§ 8, § 9.1).
That is the recurring-revenue asset. Everything in the table above is a deployment; the attestation
is the product.

**The question this exposes: if every carrier runs everything, what is the network?** § 5.4 already
answers it and it is worth restating as the load-bearing constraint on all of the above —
**identity federates via DID; message data stays resident in the deployment that received it.** The
DID is the only thing crossing deployment boundaries. Keep that true and instance-per-carrier is a
distribution model; break it and it is N disconnected islands with a shared logo.

> **Resolved 2026-12-23:** the repo is now public under MIT, and `specs/open-core-placement.md`
> decides what may be proprietary (new manager features only, under `proprietary/`). The warning
> below is kept as the record of why that decision had to be made.
>
> ⚠️ **Licensing blocked the "their own Vox Pop" option as things stood.** `bbthorson/vox-pop` is a
> **private repo that nonetheless ships an MIT `LICENSE` at its root**, while `bbthorson/antiphony`
> is public and MIT *by design* (open core — that one is correct and intentional).
>
> Private + MIT is harmless while nobody receives the code, because a permissive grant only binds
> people you actually give a copy to. **Handing a carrier a self-hosted deployment is exactly the act
> of giving them a copy** — and with that `LICENSE` file in the tree they receive a perpetual,
> irrevocable, sublicensable right to the commercial tier, with no obligation back. They could fork
> it, run it forever, and resell it to other carriers.
>
> That directly contradicts the "❌ Commercial" posture in
> [`data-separation.md`](../data-separation.md) § 1 and [`architecture.md`](../architecture.md).
> **Resolve the licensing before any carrier conversation reaches a code-delivery discussion** — the
> options are the usual ones (proprietary EULA for the app tier, or a source-available /
> BSL-style license with a commercial grant), and the choice needs counsel, not a spec. Noting it
> here because this section is where it becomes load-bearing.

---

## 4. What instance-per-carrier does *not* fix

These are properties of the **subscriber population**, not of tenancy, so a dedicated deployment
leaves them exactly as they are.

**Provisioning and lifecycle.** Accounts today are born from self-signup or from an inbound call.
A carrier needs bulk provisioning from their BSS/OSS and, more importantly, lifecycle *events*:
deactivation, port-in, port-out, SIM swap. There is no ingress for any of these.

**Number recycling — the concrete defect.** `ensureUserForPhone`
(`apps/vox-pop-api/src/adapters/outbound/firebase/user-identity-write.ts:113`) is find-or-create keyed
on the phone number in Firebase Auth:

```ts
uid = (await auth.getUserByPhoneNumber(phoneNumber)).uid;   // else createUser({ phoneNumber })
```

The binding is permanent. There is no unbind, no expiry, and no deprovision path anywhere in the
repo. When a number is reassigned from Alice to Bob, Bob's voicemail is attributed to Alice's uid,
lands in Alice's People row, and Bob inherits whatever voicemail configuration Alice had. At creator
scale this is rare and mostly touches non-users. At carrier scale it is routine.

**The carrier has the signal the consumer product never had.** They performed the reassignment and
know the exact moment; there is also an industry data source for it (the FCC's reassigned-numbers
database, built for TCPA compliance ⚠️). So the fix is an unbind event and a place to receive it — not
a redesign of the identity model. But it must exist **before** the first subscriber is provisioned,
because retrofitting means auditing every historical attribution.

---

## 5. Identity — what a carrier actually issues

### 5.1 Minting DIDs and running a PDS are different projects

A `did:plc` is created by signing a genesis operation and publishing it to the PLC directory: it needs
signing keys and DNS, not a repo server. Handle resolution is a DNS TXT record at
`_atproto.<handle>`. **A carrier can be an identity authority — issue DIDs, serve handles, attest
phone control — without operating a single MST, firehose, or OAuth server.**

That smaller lift already buys the thing the product needs: it eliminates the cross-deployment
identity fragmentation that instance-per-carrier would otherwise introduce (§ 5.4).

A full PDS is the larger claim — the carrier hosts subscribers' repos and their identity becomes
usable across the network. Worth wanting; not required first.

### 5.2 Why carriers are unusually well-suited

- **DNS at national scale.** Handle resolution *is* DNS. The part most PDS operators find annoying,
  carriers find trivial.
- **Real KYC.** Verified name, address, and a payment relationship. A carrier-attested DID is
  meaningfully stronger than a self-asserted one, and in a network full of unverified accounts that is
  arguably a bigger product than voicemail.
- **Portability is already internalized.** Local number portability forced carriers to live with
  *"the identifier is portable, the host is not"* — which is the founding premise of the DID/PDS
  split. They have had a legally mandated version of this since the 1990s.

### 5.3 Voicemail cannot live in the repo

atproto repos are public by construction and the firehose broadcasts them. There is no shipped
private-record mechanism — `specs/archive/antiphony-data-model.md` § 4 cited exactly this when deferring
federation (since superseded: atproto spaces are adopted, but they are access control, not
encryption, so the argument below still holds for voicemail):

> (a) the atproto permissioned-data spec is a rough, unshipped proposal whose access model (symmetric
> member spaces) doesn't match our directional app-sharing

Voicemail is the hardest possible case for that gap: a private message to exactly one person. So even
with a carrier PDS, **message content stays in the private store.** This is not a compromise; it is
the split `archive/antiphony-data-model.md` § 4 landed on:

> **Net:** atproto for *identity + record vocabulary*; Antiphony owns *storage, tenancy, sharing*.

The carrier PDS holds identity and public profile. The carrier's Antiphony instance holds the
messages, keyed by DID.

### 5.4 Federated identity, resident data

`ivr-service.ts` states the property the identity seam exists to protect:

> the caller's number becomes a Vox Pop uid. **Not a synthetic id:** it's the *same* uid Firebase
> phone-auth mints for that number on the web, so a voicemail and an on-domain reply from the same
> person are one identity, in one People row.

That property is **deployment-scoped**. With three carrier deployments plus consumer Vox Pop, a
consumer leaving voicemail for a Telecom-X subscriber gets a fresh uid minted inside Telecom-X's
project — call two carriers and you are three different people.

The resolution is the one `cloud-call-routing.md` § 5 already half-designs: **identity federates via
DID; message data stays resident in the deployment that received it.** A DID is deployment-independent
by construction, which is what keeps instance-per-carrier from fragmenting the consumer product.

### 5.5 Matching before minting — and the inversion it forces

Millions of people already hold DIDs. Minting a second one fragments the identity the pitch claims to
unify. The correct flow is: prove control of the existing DID out-of-band, then the carrier
**attests** the phone binding to it and mints nothing.

Follow that through and the carrier's durable asset is **not the identifier — it is the attestation.**
Minting is a one-time act with no recurring value; attestation is a service. § 8 builds the business
model on this inversion.

---

## 6. Loose linkage — attestation, not derivation

Binding the DID *tightly* to the phone number breaks two ways:

- **Recycling destroys permanence.** If the DID is derived from the number, § 4's recycling problem
  becomes unfixable rather than merely unfixed.
- **Derivation is an enumeration primitive.** Anyone could test whether a number has an identity. The
  repo already flinched at precisely this: the discovery directory uses hashed `phone→uid` with "MVP
  transient server-side HMAC, blind-pairwise as hardening" (`mobile-app.md` decision log).

**The correct shape is an attestation.** The DID is permanent and independent; the carrier separately
signs *"DID X controls +1-555-0100, verified as of date D"* — revocable, re-issuable, and carrying an
expiry. Porting revokes and the new carrier re-attests. Recycling revokes and mints a fresh binding
for the new subscriber.

This is additive rather than novel: the `aliases` field already carries `tel:` / `uid:` / `did:` /
`handle:` / `mailto:` scheme prefixes (`mobile-app.md` § 7), and `cloud-call-routing.md` § 5 already
extends it with `sip:`. A `tel:` alias with an issuer and an expiry is in-pattern.

---

## 7. Privacy, and the engineering that follows from it

### 7.1 The enumeration problem

Minting DIDs for an entire subscriber base **publishes** them. The PLC directory is public and
supports bulk export ⚠️, so "Carrier X minted 90M DIDs" is a publicly enumerable roster of that
carrier's customers — the inverse of the instinct that ruled out putting every Vox Pop account under
one shared org.

Three mitigations, in increasing order of cost:

1. **Mint lazily** — on first actual use, never for the base. Most subscribers never generate an entry.
2. **Issue random handles.** `brave-otter-4417.example.net` leaks nothing; `john.smith.example.net`
   published for 90M people is a scandal. The Reddit-style adjective-noun-number generator is trivial
   to build and is *the privacy design*, not decoration. Note that an atproto handle is a **DNS name**,
   not a display string — the namespace is public infrastructure the carrier must serve.
3. **Consider `did:web`.** There is no central directory to scrape; resolution is an HTTPS GET at a
   path the querier must already know, so it is non-enumerable by default. The cost is real: `did:web`
   control is domain control, with no rotation keys, so identity dies with the domain and portability
   is weaker. **This is a genuine trade specific to this use case — `did:plc` buys portability at the
   price of a public registry; `did:web` buys privacy at the price of issuer lock-in.**

### 7.2 Dormancy is the consent mechanism

Minting identities for people who did not ask is the largest execution risk, and it is a perception
problem as much as a legal one. A minted-but-unactivated DID — no PDS service endpoint, random handle,
no published profile — is close to inert. An activated one is a real internet identity.

**Make activation a deliberate user action.** Mint lazily, keep it dormant, let the subscriber claim
their handle. That converts *"your carrier made an internet account for you"* from a headline into an
offer.

### 7.3 Do not brand the handle namespace

`alice.att.example` follows a person to their next carrier. Carriers will want this; users will resent
it, and it manufactures a reason to abandon the identifier at churn — defeating the portability
promise that makes the whole pitch credible. Issue on a neutral domain the carrier operates but does
not brand.

### 7.4 Key custody

A carrier holding signing keys can post as the subscriber and read as them. atproto's answer is
`did:plc` **rotation keys**: the carrier hosts, but the user holds a recovery key and can leave. That
is the solution. CPNI (§ 9) is a mitigant — a legal regime already governing carriers for this class
of data, stronger than most SaaS operates under — but it is not a substitute for the user holding a key.

---

## 8. The business — attestation, not minting

**Identity is portable; verification is a subscription.**

This answers the objection a carrier executive raises immediately — *"why issue an identity the
customer keeps when they churn?"* The DID survives departure. The signed claim *"this DID controls
this number, verified, current as of today"* goes stale the moment they leave. The portability is
genuine **and** the recurring revenue is intact, because they are different things.

Who pays is open (§ 14): relying parties per verification (the Twilio Verify / Plaid shape), or the
subscriber via their plan.

### 8.1 The developer platform is two businesses — do not conflate them

Once message content is off the table (§ 5.3), "lexicon data" resolves into:

- **A verified-attestation API** — phone control, account age, KYC tier, SIM-swap recency. Small
  surface, high value, genuinely differentiated. **This is the business.**
- **Hosting public repos** — this is just being a PDS. Commodity, no moat, and Bluesky does it better.

A third category — carrier-native lexicons for call metadata (reachability, presence, spam signals) —
is the most differentiated data a carrier holds and the most legally constrained. See § 9.

### 8.2 Payments — be the authorization layer, not the settlement layer

Direct carrier billing already exists, but it identifies the user through network-level mechanisms
(MSISDN header enrichment, SMS confirmation) that are fragile and break off-network — wifi, VPN,
roaming. **A DID replaces that with a portable, cryptographically verifiable identity that works
anywhere**, decoupling the payment rail from network presence. That is a real unlock, and it is why
payments are in this doc at all.

But carrier billing did not fail in the US for want of authentication:

- revenue share was worse than the app stores' ⚠️;
- "cramming" — unauthorized third-party charges on phone bills — drew FTC action against the major
  carriers in the mid-2010s ⚠️, leaving regulators permanently wary of expanding the rail;
- becoming merchant of record raises money-transmission questions. The EU's PSD2 carve-out for
  carrier billing carries explicit per-transaction and monthly caps ⚠️ precisely to stop it becoming
  general payments.

The higher-margin, lower-liability position is the one Apple occupies: hold the identity and the
tokenization, not the money. For a carrier that means selling *"this DID is a real, verified account,
five years old, no SIM swap in 90 days, good for this amount"* into someone else's payment flow — no
chargeback exposure, no licensing.

**Crucially, that is the same attestation business applied to commerce.** Settlement forks the thesis;
authorization converges with it. That is the test for whether a payments feature belongs here.

---

## 9. CPNI, and what it means for the lexicon

**Customer Proprietary Network Information** — a US regulatory category under Section 222 of the
Communications Act (added by the 1996 Telecom Act), enforced by the FCC ⚠️. It covers information a
carrier obtains by virtue of providing service: numbers called and calling, times, dates, durations,
location data, and subscribed services.

**CPNI is metadata, not content.** Voicemail *content* falls under ECPA / the Stored Communications
Act instead. But the record of who called whom and when is squarely CPNI.

The rules, roughly ⚠️: carriers may use CPNI to provide and bill for the service without asking;
marketing beyond the existing service relationship requires consent (opt-out or opt-in by use); and
third-party sharing generally requires opt-in. There are also annual employee training, yearly FCC
compliance certifications, and breach-notification obligations.

**The cautionary tale is directly on point:** around 2024 the FCC fined the major carriers roughly
$200M collectively for selling subscriber location data to aggregators who resold it downstream ⚠️.
That is precisely the failure mode this design sits next to — carrier-initiated data brokerage.

CPNI also cuts the other way: it is a **moat**. It is a compliance regime carriers already staff,
audit, and certify for, and that Google would have to build from nothing.

### 9.1 Public schema, private instances

"Should the call-metadata lexicon be public or private" unbundles into three different things:

| | What it is | Disposition |
|---|---|---|
| **Raw CDR-shaped data** | who called whom, when, duration | CPNI proper. Never leaves the carrier absent user-directed disclosure or legal process. **Not a lexicon at all** — regulated operational data, not protocol data |
| **Derived reputation signals** | spam scores, reachability | Differentiated but dangerous: an assertion *about the caller*, who is likely not your subscriber and has consented to nothing |
| **User-consented attestations** | "this DID controls this number, verified today" | **The business.** Private by default, disclosed per request under user direction |

On the middle row, the repo has already reasoned this through and landed on research-only, risk-first
(`mobile-app.md` § 11): defamation exposure, poisoning by coordinated false reports, false positives
eroding the core trust promise, and *"a public ledger of 'who is a spammer' is a surveillance
surface."* That verdict holds harder when the publisher is a carrier with 90M subscribers.

**The resolution: public schema, private instances.** A lexicon can define the *shape* of a signed
assertion that travels point-to-point as a credential without any instance entering a repo or the
firehose. The vocabulary is open — anyone can implement it, which is what makes it a platform — while
every actual claim moves only when its subject directs it.

This is also the CPNI-safe posture. **User-initiated disclosure is a different legal shape than
carrier-initiated sharing:** the subscriber exercising control over their own information, rather than
the carrier brokering it. Precedent already exists in the specs — the `sip:` alias and the `aliases`
field (`cloud-call-routing.md` § 5) are directory entries resolved on demand, not broadcast records.

> **The practical test.** If the developer platform is *"implement our lexicon, request an
> attestation, the user approves it,"* there is a real business with a clean consent story. If it is
> ever *"subscribe to our feed of call signals,"* it has rebuilt the location-data brokerage that drew
> nine-figure fines.

---

## 10. Prior art — why this is not ZenKey again

The first objection from anyone in telecom will be that carriers already tried this. AT&T, Verizon,
T-Mobile and Sprint jointly built a carrier identity product — Project Verify, later ZenKey — around
2019, and shut it down a few years later ⚠️.

The shape of that failure is the instructive part, and it is worth stating **unprompted** in any
pitch: ZenKey was **a login button**. It required developer adoption before it delivered any consumer
value, it had no product of its own, and it asked users to care about identity.

The voicemail wedge differs structurally on exactly those axes: it ships consumer value on day one,
needs zero developer adoption to be worth doing, and accumulates the identity layer as a byproduct
(§ 1). That is a genuine answer rather than a rationalization — but it only works if the voicemail
product is independently good enough to justify itself with no identity story attached.

---

## 11. Go-to-market — MVNO evaluated, and the sequencing that follows

**Question:** should we operate our own MVNO on this architecture rather than waiting for a carrier
to adopt it?

**Verdict: no for the identity thesis; live for the call-killer thesis; and neither is the first
move.** These are separable and must not borrow each other's justification.

### 11.1 Why an MVNO breaks the identity thesis

The thesis' power is **inherited coverage** (§ 1). A tier-1 does not acquire 90M subscribers to mint
90M DIDs — they are already provisioned, KYC'd, and billed, so identity accumulates as a byproduct.

An MVNO starts at zero and buys subscribers one at a time through paid marketing, at a wireless CAC
running into the hundreds of dollars against MVNO ARPU of roughly $15–40/month ⚠️. That is the most
expensive conceivable way to mint a DID, and no attestation business supports the price.

Worse, it reintroduces the exact failure this design claims to avoid. **ZenKey died of cold start**
(§ 10). An identity network whose subscribers must be purchased has the same disease with worse unit
economics. *The wedge only works at scale you inherit, never at scale you must acquire.*

### 11.2 What operating one would cost

The feasibility argument leans on voicemail being a **terminating** service — the carrier's numbers,
E911, and STIR/SHAKEN are inherited, not owned (§ 5, and `cloud-call-routing.md` § 4b on why that
matters). **Running an MVNO discards that exemption** and takes on the full originating-provider load:
FCC registration and Form 499-A filings, USF contributions, state-level obligations, 911 fees,
CALEA / lawful intercept, STIR/SHAKEN attestation, number-porting operations, and telecom tax ⚠️ —
which is its own discipline.

Plus the operating company: SIM/eSIM provisioning, porting support, billing, and a support queue
whose top ticket is *"my phone doesn't work."*

The economics are structurally hostile independent of execution: the wholesale rate is set by the MNO,
who is also the competitor. Mint Mobile is probably the best-run recent example and required years of
extraordinary marketing spend before selling to T-Mobile (~$1.35B, announced 2023) ⚠️ — a good
outcome, but fundamentally a **price play**, and price is what an identity product must not compete
on.

### 11.3 Where an MVNO genuinely wins — a different thesis

The strongest argument for operating one has nothing to do with identity.
[`cloud-call-routing.md`](./cloud-call-routing.md) is, end to end, a workaround for one constraint:

> **CFU is still user-set, not programmatic.** Same MMI constraint as Phase 1: a Play-Store app cannot
> set forwarding itself (`setCallForwarding` needs `MODIFY_PHONE_STATE` / carrier privileges).

— compounded by § 1 of that doc, where whether a decline emits `SIP 486` or a global `603` is
Carrier-Config dependent, *"not by whether the app or the user triggered it."*

**An MVNO has carrier privileges.** Call routing stops being an MMI code the user dials and hopes
stays set, and becomes a provisioning decision in an HLR/HSS we control. No 486-vs-603 lottery, no CFU
that can silently unset, no guided dialer-intent flow. The capture-all problem that
`cloud-call-routing.md` spends its full length designing around simply does not arise.

That is real — but it argues for the **consumer call-killer** ([`mobile-app.md`](./mobile-app.md)),
not for this document's thesis. Different reason, different company, different pitch. A strategy that
lets these two justify each other needs two miracles.

### 11.4 The recommended first move — sell *to* MVNOs

MVNOs are the reachable version of the carrier customer, and a better first design partner than a
tier-1:

- They compete purely on price today and know it. Differentiation is existential, not discretionary.
- **No incumbent voicemail team whose job is being eliminated** — the political blocker inside a
  tier-1.
- They already run BSS/OSS, so § 4's provisioning and lifecycle gaps are covered *by the customer*.
- Sales cycles in months rather than the 18–36 a tier-1 procurement takes.

Land two or three and *"we run this in production for N operators"* becomes the proof point that makes
the tier-1 conversation possible. This is the sequencing the rest of this doc assumes but does not
state.

### 11.5 Numbers do not require an MVNO

Worth stating explicitly, because it is easy to conflate: **we already provision phone numbers.**
`apps/telephony/src/lib/twilio-numbers.ts` purchases and releases DIDs through a CPaaS today.

What an MVNO additionally buys is **primary-line status** and the **KYC-plus-billing relationship** —
which does matter for attestation value (§ 8), but is obtainable by other means and is not worth a
telecom license on its own.

---

## 12. Media handling at carrier scale

Orthogonal to identity, but it is the operational constraint that bites first.

**Today's byte path for one voicemail:**

1. `fetchTwilioRecording` GETs the recording and does `new Uint8Array(await res.arrayBuffer())`
   (`apps/telephony/src/lib/twilio-recording.ts:100`) — the whole file lands in telephony's heap.
2. It is appended to `FormData` and POSTed to the BFF's `/system/audio/upload`.
3. The BFF does `await c.req.formData()` — **materialized a second time** — then validates size and
   MIME (25MB cap).
4. `uploadBlobToAntiphony` streams it onward. This hop *is* careful and never re-materializes.

Net: **three wire crossings of the full media and two in-memory materializations**, across two
request-scoped Cloud Run services.

This is deliberate and the rationale is sound at current scale.
`apps/vox-pop-api/src/adapters/inbound/rest/system-audio-upload.ts` explains that letting the BFF
fetch a `RecordingUrl` would put an authenticated fetch-arbitrary-URL primitive (SSRF-shaped) inside
the BFF, move Twilio's credentials out of the only service that should hold them, and fail to
generalize to the Android app, which *has bytes and no URL*.

**The carrier-scale alternative is not "let the BFF fetch a URL."** It is to remove the control plane
from the byte path while keeping the bytes-in security property:

1. **Pre-signed direct-to-storage.** The BFF issues a scoped, single-use, size- and
   content-type-constrained upload URL; the channel PUTs straight to object storage; the BFF sees only
   `{ storageKey, size, digest }` and mints the blob ref. No fetch primitive, no credential movement,
   bytes cross once. Precedent: `specs/archive/signed-url-migration.md`.
2. **A media plane the switch writes to directly.** The media server writes the file as part of the
   call and only a control message reaches the app tier. This is what the unimplemented `'internal'`
   arm of `SipProvider` (`lib/adapters/index.ts:4`) is a hook for.
3. **Streamed ingest**, if the topology is kept — piping instead of `arrayBuffer()` removes the
   memory materializations. 25MB × concurrency is a real per-instance ceiling on Cloud Run. Still
   three crossings.

**The same shape afflicts the greeting path.** `resolvePromptAudio` does an HTTP HEAD probe, and a
cache miss triggers an ffmpeg transcode in a Cloud Function *inside the live-call webhook budget*,
with a candid comment that the first call after a prompt change is degraded. A carrier transcodes once
at record time into the codec the switch wants — G.711 / G.722 / AMR-WB, not mp3.

---

## 13. Decision log

- **2026-08-05:** Doc created from a feasibility review of `apps/telephony` + the BFF system routes.
- **2026-08-10:** **"Theirs or ours" is four decisions, not one** (§ 3.1). App layer: theirs
  (instance-per-carrier, already decided). Antiphony: technically either — it is already multi-tenant
  by service token — but residency pushes to theirs, and MIT/public makes that cheap. PDS: probably
  neither at first, per § 5.1 and § 5.5. Telephony: theirs. What stays ours is the attestation service
  and the schema, not any layer.
- **2026-08-10:** ⚠️ **Licensing is an open blocker on carrier self-hosting.** `bbthorson/vox-pop` is
  private but ships an MIT `LICENSE` at root, so delivering a self-hosted instance would grant the
  carrier perpetual, sublicensable rights to the commercial tier — contradicting the "❌ Commercial"
  posture in `data-separation.md`. Must be resolved with counsel before any carrier conversation
  reaches code delivery (§ 3.1).
- **2026-08-05:** **Instance-per-carrier, not an operator tenant record.** An earlier proposal for an
  `OperatorRecord` above `OrganizationRecord` was withdrawn: residency and carrier procurement force a
  dedicated deployment anyway, which dissolves numbering, policy, and billing-axis modeling (§ 3).
  `OrganizationRecord` keeps its current meaning for a carrier's business customers.
- **2026-08-05:** **The "voicemail needs a prompt" objection was withdrawn.** A stock greeting *is* a
  prompt; auto-provisioning one satisfies the model. What survives is a quota/visibility question —
  greetings must be a non-publishable prompt variant that does not consume the one-live-prompt free
  tier (§ 2.1).
- **2026-08-05:** **Minting DIDs ≠ running a PDS.** A carrier can be an identity authority with signing
  keys and DNS alone. A full PDS is a separate, larger, later decision (§ 5.1).
- **2026-08-05:** **Voicemail content never enters an atproto repo.** Repos are public and the
  permissioned-data spec is unshipped; identity federates, message data stays resident (§ 5.3–5.4).
- **2026-08-05:** **Phone↔DID linkage is an attestation, never a derivation** — revocable,
  re-issuable, expiring, carried as a `tel:` alias on the existing `aliases` field (§ 6).
- **2026-08-05:** **Handles are random and unbranded** (`brave-otter-4417`), minted lazily, and dormant
  until the subscriber activates them. Privacy design, not decoration (§ 7).
- **2026-08-05:** **The durable asset is the attestation, not the identifier.** Identity is portable;
  verification is a subscription (§ 5.5, § 8).
- **2026-08-05:** **Payments: authorization, not settlement.** Sell the verified-account signal into
  someone else's payment flow; do not become merchant of record (§ 8.2).
- **2026-08-05:** **Call-metadata lexicon = public schema, private instances.** Raw CDR data is not
  protocol data; reputation signals stay research-only per `mobile-app.md` § 11; attestations move only
  under user direction (§ 9.1).
- **2026-08-05:** **Number recycling must be solved before the first subscriber is provisioned** —
  `ensureUserForPhone` binds phone→uid permanently with no unbind path (§ 4).
- **2026-08-05:** **Operating our own MVNO is declined for the identity thesis.** Cold start inverts
  the inherited-coverage advantage the whole wedge rests on, and reintroduces ZenKey's failure mode at
  worse unit economics; it also discards the terminating-service exemption from originating-provider
  regulation (§ 11.1–11.2).
- **2026-08-05:** **MVNO remains live for the *call-killer* thesis, and only that one.** Carrier
  privileges dissolve `cloud-call-routing.md`'s central constraint (user-set CFU + the
  Carrier-Config-dependent 486-vs-603 decline). Recorded so the two theses do not borrow each other's
  justification (§ 11.3).
- **2026-08-05:** **First customer is an MVNO, not a tier-1.** No incumbent voicemail team to displace,
  BSS/OSS already run by the customer, existential need to differentiate, sales cycle in months.
  Tier-1 follows the production proof point (§ 11.4).

---

## 14. Open questions

- **Who pays for attestation** — relying parties per verification, or the subscriber via their plan?
  This determines whether the developer platform is self-serve or enterprise-sold.
- **`did:plc` vs `did:web`** (§ 7.1) — portability versus non-enumerability. Needs a decision before
  any minting design, since it is not reversible for already-issued identities. Verify current PLC
  directory export behavior first.
- **Lifecycle event ingress.** What does the carrier's BSS/OSS actually emit for port-out,
  deactivation, and SIM swap, and in what format? The recycling fix (§ 4) is blocked on this.
- **Matching flow for subscribers who already hold a DID** (§ 5.5) — what is the out-of-band proof,
  and what is the UX when a carrier must attest to an identity it did not issue?
- **Does the voicemail product stand alone?** § 10's answer to ZenKey depends on it. If it needs the
  identity story to be worth building, the wedge argument collapses.
- **Greeting quota mechanics** (§ 2.1) — is the stock greeting a distinct record type, a flag on
  `PromptRecord`, or a visibility state?
- **Codec and media-plane requirements.** Which of § 12's three options does a real carrier
  integration demand, and does `'internal'` mean an adapter or a rewrite?
- **Which MVNOs, concretely?** § 11.4 asserts they are the better first customer but names none.
  Needs a real target list with subscriber counts and an assessment of who actually buys differentiated
  services versus who is a pure price reseller.
- **Does the call-killer thesis want its own MVNO analysis?** § 11.3 finds a genuine technical win but
  parks it. That belongs in `mobile-app.md`, evaluated against *its* economics, not this doc's.
- **International regime.** CPNI is US-only; the EU runs on the ePrivacy Directive plus GDPR with a
  different consent model. A non-US pitch needs its own analysis.
- **Regulatory review.** Everything in § 8.2 and § 9 is orientation, not advice. Telecom counsel
  before commitment.
