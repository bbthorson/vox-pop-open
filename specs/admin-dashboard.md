---
status: partial
last_validated: 2026-12-19
---

# Admin Dashboard — the internal operator console

> **Status: P0 built 2026-08-20 (§ 13); P1–P4 remain design.** What exists: the
> `did` session claim, `ADMIN_DIDS` + `requireAdmin()`
> (`apps/vox-pop-api/src/middleware/admin-auth.ts`), the `/api/v1/admin` router
> with **every § 5 route mounted and gated**, the `(admin)` route group with its
> server-side gate and warning chrome, and a live `GET /admin/overview` covering
> § 6.1's health and pipeline bands. What did not at that date (the updates
> below supersede this; today only PII reveal still answers 501): every route
> body from P1 onward answers **501**, there is no `admin_audit` collection yet, and the
> console lives at `/admin` on the inbox host rather than `admin.voxpop.audio` —
> the interim § 4 sanctions, with the shared-origin risk that section names.
>
> **Ops and Audit landed 2026-09-26, ahead of the rest of P1/P3.** The
> `admin_audit` table (`apps/vox-pop-api/migrations/0009_admin_audit.sql`) is
> append-only by trigger, with one allowed write: a NULL `result` filled once.
> Every mutation inserts its row *before* acting, so a failed audit write
> refuses the action (§ 7), then records the outcome. The Ops screen runs the
> sweep and single-reply re-enrichment in-process (§ 6.4), and adds one read
> § 6.4 did not list: `GET /admin/ops/replies?status=` returns the replies
> behind each Overview tile. Note that the Overview "Errors" tile counts
> replies whose **Antiphony transcription failed**. The sweep claims `pending`
> only, so those are not retryable from here.
>
>
> **The Processing screen landed 2026-12-09** (§ 6.4a): Antiphony's side of
> the audio — denoise, trim, transcribe, waveform, assess — read through
> `dev.antiphony.tenant.getProcessingHealth`, with an audited per-post redrive.
> It needs `@antiphony/shared` 0.18.0.
>
> **The volume band landed 2026-11-12** (§ 6.1 band 3, § 6.6): the BFF's first
> XRPC call, `dev.antiphony.tenant.getStats`, through
> `apps/vox-pop-api/src/lib/antiphony-xrpc.ts`, cached for 60s in
> `apps/vox-pop-api/src/lib/tenant-stats.ts`, and set beside the app layer's
> reply count.
>
> **Users (search + detail) landed 2026-09-26, read-only.** Search reads the
> `users` table directly (`apps/vox-pop-api/src/adapters/outbound/postgres/admin-user-directory.ts`),
> deactivated accounts included, phone numbers masked in the response. The
> detail view (`apps/vox-pop-api/src/lib/admin-user-detail.ts`) degrades per
> section and reads the creator's prompts from Antiphony as that uid, only after
> the uid is confirmed to be one of ours.
>
> **Disable landed 2026-09-26** (`POST /admin/users/:uid/disable`, audited as
> `user.disable` / `user.enable`). It sets `users.status = 'disabled'`, which
> `issueSession` refuses for every door, and deletes the account's refresh
> families. A creator's access token already in hand lasts at most 15 minutes;
> a responder's would last 12 hours, so `requireAuth` checks the flag for
> responder sessions. Profile, handle and content are untouched. That answers
> open question 3.
>
> **Content and takedown landed 2026-09-26, for prompts only.** A reply is
> private to its prompt's owner and never published, so there is nothing public
> to take down. The hidden flag is `prompt_app_state.moderation_hidden_at`
> (migration 0010), beside the owner's `status` rather than in it, so the owner
> cannot undo it. A hidden prompt 404s for everyone but its author, drops out of
> the public profile list, and refuses new replies at any depth
> (`apps/vox-pop-api/src/lib/reply-creation.ts`). § 6.3's app-layer list is
> weaker than written: `prompt_app_state` rows are created lazily, so the list
> shows hidden and recently active prompts only, by id, and the complete titled
> list is the Users page. The route is `hourly`, not `sensitive`. PII reveal
> still answers 501.
>
> **Reports landed 2026-12-19.** Readers report public prompts anonymously
> (`POST /api/v1/reports`), and the console's Reports screen works the open
> queue: hide (the same § 8 flag, audited as `report.hide`) or dismiss. The
> Overview shows the open count. The process is
> [`docs/moderation.md`](../docs/moderation.md). Operators are pushed to on a
> prompt's first report and reminded daily while any are open (2026-12-20).
>
> **P4's code half landed 2026-08-22.** The hostname routing, the hostname-aware
> OAuth client identity (§ 4's fourth cost item), the `/login` passthrough that
> gives the console a door on its own origin, and the BFF's CORS entry are all
> in. What remains is not code: attach `admin.voxpop.audio` as a Custom Domain
> on the `vox-pop-inbox` Worker, set `ADMIN_HOST` on it, and put Cloudflare
> Access on the host (§ 3.6). Until `ADMIN_HOST` is set every one of those code
> paths is a no-op and the interim stands.
>
> **Two sections are now out of date and were written before the Cloudflare
> move landed** (Phase D, 2026-08-20). § 3.6 and § 4 both sequence work "after
> the `apps/web` cutover" — that gate is long open, and the BFF itself is now a
> Worker too. § 11's Firebase-exit table is **historical**: there is no Firebase
> left in the BFF, so "user disable = the Firebase Auth `disabled` flag" no
> longer describes anything, and open question 3 is now live rather than
> deferred. Read those three with that correction.
>
> **Scope:** a *staff* console for operating Vox Pop — not the
> org-admin experience. Org roles (`owner`/`admin`/`member`) are a customer-facing
> access construct and live in [`organizations.md`](organizations.md); the word
> "admin" means two unrelated things in this repo and § 2 draws the line.
>
> **Decisions shaping everything below** (1–3 recorded 2026-08-09, 4–5 on
> 2026-08-10):
> **(1) Auth is DID-rooted and Firebase-free** — AT Protocol OAuth against a DID
> allowlist, on the BFF's own session JWT, assembled entirely from shipped parts
> (§ 3). The console is the right first consumer of DID-native auth precisely
> because it has no customers to migrate.
> **(2) The Antiphony service token gives per-user canonical visibility today,
> but no tenancy-wide totals** (§ 6.5) — verified against the deployed platform
> surface, not just its docs. *(Out of date since 2026-11-11: Antiphony now
> serves tenancy-wide totals, § 6.6.)*
> **(3) A staff org owned by the master account carries identity and
> attribution, but not authorization** (§ 3.7) — it supplies an org DID before
> org DIDs exist generally (decided 2026-10-11: every org gets a minted `did:plc`,
> `organizations.md` § 5; minted by its group host, not Antiphony, since
> 2026-11-01), while the DID allowlist stays the gate
> so that a customer-facing invite endpoint can never grant platform admin.
> **(4) Admins are individual staff DIDs**, with the master DID retained only as
> break-glass (§ 3.4).
> **(5) DID-keyed org membership lands for _all_ orgs**, not as a system-org
> special case (§ 3.7) — which resolves the org-identity question
> `drafts/identity-roadmap.md` has marked DEFERRED, and makes the staff org the
> pilot for a general migration rather than an exception to the model.

## 1. Why this exists

Vox Pop is pre-beta with a single operator. Every question that operator
currently answers — *is the enrichment pipeline moving? did that creator's
telephony connector ever come up? why does this user have no handle? who
uploaded the reply that 500'd?* — is answered today by one of three things:

1. The Firebase console (raw Firestore documents, no joins, no Antiphony data).
2. A `curl` against a `/api/v1/system/*` endpoint with the shared secret pasted
   from Secret Manager.
3. A log dive in Cloud Run.

None of those survive contact with a second person, and two of them require
handing out a credential (`SYSTEM_AUTH_TOKEN`) that authenticates as *every
sibling service at once*. The console's job is to make the ten questions that
actually get asked answerable in a browser, with an audit trail, without
distributing that secret.

**The design constraint that shapes everything below:** this is a tool for a
team of one to five, used a few times a day. It is not a product. Every feature
that isn't one of those ten questions is deferred (§ 14). "Fairly simple" is the
requirement, not a compromise.

## 2. Scope

### In scope (v1)

| Screen | Answers |
| :--- | :--- |
| **Overview** | Is the system healthy? Is the enrichment pipeline moving? How much happened in the last 24h/7d? |
| **Users** | Who is this person, what identities do they hold, what's attached to their account, and can I disable them? |
| **Content** | What was posted recently, and can I take something down? |
| **Ops** | Run the enrichment sweep by hand; re-run enrichment for one stuck reply. |
| **Audit** | What did staff do in here, and when? |

### Explicitly not in scope

- **Org administration.** Managing an org's members/roles/invites is a *customer*
  capability that already ships (`/api/v1/organizations/*`). This console reads
  org membership for support context and never writes it. (§ 3.7 does add one
  small change *to* the org model — a `system: true` flag — but that is a guard
  on the customer endpoints, not an admin capability over orgs.)
- **Impersonation / "log in as user."** The single highest-value support feature
  and the single most dangerous one. Deferred deliberately — see § 14.
- **Billing and plans.** No Stripe, no self-serve purchase. When that lands it
  gets its own screen and its own spec section.

  > **Partial exception, and it is deliberate.** Granting a tier by hand *is* an
  > operator action, and it exists today: `PUT /api/v1/system/users/:uid/tier`
  > behind system-auth, driven by `scripts/grant-tier.mjs`. That endpoint is the
  > seam this console should use for the Users screen's grant action — it
  > validates the tier, writes the provenance cluster
  > (`tierSource`/`tierGrantedAt`/`tierGrantedBy`), and logs an audit line, none
  > of which a direct Firestore write does. **Do not re-implement the write.**
  > See `docs/feature-gates.md` § "How an account becomes `creator_pro`".
- **Writes to Antiphony.** The console never mutates canonical records. Takedown
  is an app-layer visibility flag (§ 8). Hard deletion is an Antiphony
  capability and stays there.
- **Analytics / BI.** The Overview screen shows operational health, not product
  metrics. Cohorts, funnels, and retention are a different tool.
- **A separate deployable.** It's a route group in `apps/web` served on its own
  hostname (§ 4). Splitting it into its own app is a Plan D-shaped decision to
  make later, on a trigger, if ever.

## 3. Authorization — DID-rooted, deliberately Firebase-free

The console is the **best possible first consumer of DID-native auth**: it has
one to five users, all of them staff, none of them customers, and no migration
cost if it changes. Building its auth on Firebase would mean building the one
new surface in the codebase on the tier we intend to leave. So it doesn't.

**The whole chain below already exists in the codebase.** This is an assembly,
not a build.

### 3.1 The three DIDs (get these straight before reading further)

Vox Pop has two DIDs today and they are not interchangeable:

| DID | What it is | Can you authenticate as it? |
| :--- | :--- | :--- |
| `did:web:did.voxpop.audio` | The **app** DID — authority segment of every post URI, per Antiphony's app-as-repo-owner model. Hosted on the `vox-pop-did` Cloudflare Pages project (`infra/did-web/`). | **No.** Its DID document (`infra/did-web/public/.well-known/did.json`) contains a service endpoint and nothing else — `alsoKnownAs: []`, no `verificationMethod`, no keys. It is a pointer, not an identity you can hold. |
| `did:plc:zp6xkzxo5uzgstgiy77iiz5j` | The **account** — `vox-pop-audio.bsky.social`, handle `voxpop.audio`. A real AT Protocol account on a real PDS, with real credentials. | **Yes**, via AT Protocol OAuth. This is the "master account" the console gates on. |
| *(individual staff DIDs)* | Each operator's own AT Protocol account. | Yes, same ceremony. |

The apex handle assertion lives at `apps/public/public/.well-known/atproto-did`
and contains exactly `did:plc:zp6xkzxo5uzgstgiy77iiz5j`. **`apps/public` is
already a Cloudflare Worker**, so that file is already served off Cloudflare,
already Firebase-independent.

### 3.2 What the Cloudflare hosting actually buys us

Directly answering "can we leverage the Cloudflare page": **yes, but the useful
page is the apex one, not the `did.voxpop.audio` one.**

- **`did.voxpop.audio` (the Pages project) cannot be an auth root.** No keys in
  the document, by design — and it must stay that way. That project's job is
  resolving permanent post URIs; coupling it to login would put the auth path
  behind the one static site whose outage already breaks every citable Vox Pop
  address.
- **The apex `.well-known/atproto-did` is the leverage.** It is what makes
  `voxpop.audio` a resolvable AT Protocol *handle* for the master account. An
  operator types `voxpop.audio` into the login box; the OAuth client resolves the
  handle via that Cloudflare-served file → `did:plc:zp6…` → the account's PDS →
  standard OAuth ceremony. No Firebase anywhere in that resolution, and no new
  infrastructure — the file is already deployed and already correct.

So the Cloudflare page isn't a credential store; it's the **name → identity**
binding that makes DID login work with a memorable handle instead of a pasted
`did:plc:` string. That is a real and sufficient use of it.

### 3.3 The flow

Every piece is shipped:

1. **Login.** `POST /api/v1/atproto/authorize-login` (`apps/web`) — takes a
   handle, requires no existing session, encodes `mode: 'login'` in the OAuth
   state. Built for creator DID login (PR #552); the console reuses it unchanged.
2. **Resolution.** `voxpop.audio` → `did:plc:zp6…` via § 3.2's apex file, or a
   staff member's own handle → their own DID.
3. **Session.** The BFF mints its **own EdDSA session JWT**
   (`lib/auth/session-jwt.ts`), signed with `SESSION_JWT_PRIVATE_KEY`, verifiable
   against the published JWKS at `/.well-known/jwks.json`. This primitive is
   already in production and **has no Firebase dependency at all**.
4. **Authorization.** `requireAdmin()` reads the verified DID off the session and
   checks it against the allowlist (§ 3.4).

**The one change to shipped code:** `SessionJwtClaims` gains a `did` claim
(today it carries only `currentOrg`, and its comment says "kept deliberately
small" — this keeps that promise: one field).

```typescript
export interface SessionJwtClaims {
    currentOrg?: string | null;
    /** Verified AT Protocol DID, when the session was established via OAuth. */
    did?: string;
}
```

**Where the claim's value comes from (amended 2026-09-05).** `POST
/system/auth/session` accepted the DID in its **request body** until the launch
audit. That made the claim a caller assertion rather than a fact about the
account: anything holding `SYSTEM_AUTH_TOKEN` — one flat secret shared by four
Workers — could mint `{ uid: <a uid it controls>, did: <an admin's DID> }` and
satisfy `requireAdmin()`. The mint now reads the DID off the uid's stored
Bluesky identity, which `/system/atproto/signin` writes after the ceremony, and
only for `audience: 'creator'`. Nothing on the wire can name it.

**What the admin path deliberately skips:** today the atproto callback bridges
DID → a Firebase custom token → a Firebase uid, so that the existing session and
uid machinery keeps working for creators. The admin session skips that bridge
entirely and stays DID-keyed end to end. That bridge is exactly the Firebase
coupling we're trying not to add to; the console needs a *human identity*, not a
uid to join app data on.

### 3.4 The allowlist

**An environment variable, not a database.**

```
ADMIN_DIDS="did:plc:zp6xkzxo5uzgstgiy77iiz5j,did:plc:<brad>,…"
```

A Worker secret in production (`wrangler secret put`, like
`APP_DID_SIGNING_KEY` and `SESSION_JWT_PRIVATE_KEY`), `.env` locally.
Parsed once at startup, fail-closed: **unset means no admins**, never "all
requests allowed" — the same posture `requireSystemAuth()` already takes on a
missing `SYSTEM_AUTH_TOKEN`.

Why env rather than the Firestore collection an earlier draft of this spec
proposed, or a roster file on the Cloudflare Pages site:

| Option | Verdict |
| :--- | :--- |
| **Env var** ✅ | No Firebase. No network call on the auth path. Rotates by redeploy (minutes). Fail-closed by construction. |
| Firestore `admin_users` | Works today, dies with the Firebase exit. Would have to be built twice. |
| Roster JSON on `did.voxpop.audio` | Tempting — grants become git-reviewed PRs. But it puts an HTTP fetch on the authorization path and makes a static-site deploy an admin-granting authority. A Cloudflare token compromise would already be bad; this makes it *directly* an admin bypass. Revisit only with signature verification. |

**Decided (2026-08-10): individual staff DIDs, master as break-glass.** Each
operator is on the list under their own AT Protocol DID. The master DID is on it
too, but only as bootstrap and emergency access — a shared credential produces a
single audit actor forever (§ 7) and cannot be revoked for one person. Because
the audit log records the acting DID, a master-account action is *visibly* a
break-glass action rather than an anonymous one, which is the property that makes
keeping it on the list safe.

No roles, no permission matrix — **for now**. A role system for a console with
one user will be wrong by the time it has three. When roles do arrive they
should come from the staff org's existing `owner`/`admin`/`member` vocabulary
rather than a new one; § 3.7 covers why that lands after the Firebase exit
rather than now.

### 3.5 The middleware

```typescript
// apps/vox-pop-api/src/middleware/admin-auth.ts
export const requireAdmin = (): MiddlewareHandler => { /* … */ };
```

Mounted **after** `requireAuth()`, never instead of it. `requireAuth()`
establishes *who*; `requireAdmin()` establishes *whether*. Three rules:

- **Requires a `did` claim.** A session with no verified DID is not an admin
  session, whatever uid it carries. This closes the token-flavor gap that a
  uid-based allowlist would have had: `sessionVerifier` accepts three token
  flavors — opaque BFF session (what `apps/public` mints for **phone-OTP
  responders**), our EdDSA session JWT, and a Firebase ID token — and all three
  resolve to a bare `{ uid }` with no marker of which. Gating on a claim only the
  OAuth path can set makes the flavor question moot instead of a caveat.
- **Returns 404, not 403.** A prober should not learn that `/api/v1/admin/*`
  exists. The console treats any 404 from the admin surface as "you are not an
  admin."
- **Not `requireSystemAuth()`.** That authenticates a *deployable* via shared
  secret, carries no human identity, and therefore can produce no audit trail.
  When the console triggers a system-tier operation (§ 6.4), the BFF does it
  in-process — the browser never holds that secret.

Revocation is a redeploy with the DID removed, plus (for immediacy) revoking the
session. Do not add a caching layer here: there is nothing to cache, which is the
point.

### 3.6 Optional second gate: Cloudflare Access

Worth taking, cheaply, and it gets cheaper as the Firebase exit proceeds. The
zone is already on Cloudflare; `apps/public` and `apps/embed` are already
Workers; `apps/web`'s Workers cutover was completed 2026-08-15
([`docs/archive/apps-web-cloudflare-cutover.md`](../docs/archive/apps-web-cloudflare-cutover.md)). With `apps/web` as a Worker, putting
Cloudflare Access in front of `/admin*` gates the console **at the edge, before a
request reaches application code at all**.

It is defense in depth, not a replacement: Access authenticates a human to
Cloudflare and injects a signed `Cf-Access-Jwt-Assertion` header, but the BFF
still needs the DID for the audit trail. Two independent gates — an edge identity
and an application identity — for one added header verification.

Sequencing: this lands *after* the `apps/web` cutover. Don't block the console on
it, and don't build the console in a way that depends on it.

### 3.7 The staff organization — extending the org model, not the auth model

**Decision (2026-08-09): create a "Vox Pop" org owned by the master account, and
use it for identity and attribution — but keep `ADMIN_DIDS` as the
authorization gate.** Take the modeling; reject the coupling. The reasons for
both halves are below, because the tempting version of this idea (admin =
membership in the staff org) has a specific hole.

#### Why the org is worth creating

This is not a workaround for the allowlist — it earns its place independently:

- **It supplies an org DID before the general mechanism exists.** Decided
  2026-10-11 ([`organizations.md`](organizations.md) § 5): every org gets a
  `did:plc` at its first kept post. (This said "minted by Antiphony"; since
  2026-11-01 the org's group host mints it, and Antiphony cannot hold records
  under it.) Until that ships, the
  master account **is** the staff org's DID; once it ships, the staff org gets a
  minted DID like any other, and the master account stays its owner. Likewise
  [`drafts/identity-roadmap.md`](drafts/identity-roadmap.md) defers "org as an
  AT-Proto entity" pending a product call. The staff org is the lowest-stakes
  possible first instance of it: one org, no customers, no billing, fully
  reversible.
- **The codebase already anticipates it.** `scripts/migrate-app-did-and-author.ts`
  defines `VOXPOP_USER_ID = 'vox-pop-master'` and comments it as *"The synthetic
  user the Vox Pop brand posts as; **becomes the org account**."* The intent is
  already recorded; this names it.
- **It gives the console an entity to be.** The audit log's actor, the admin
  chrome's label, and "who took this action" all read better as a member of an
  organization than as a string in an env var.

#### Why it must not be the authorization gate

Making staff-org membership grant platform admin fails on four counts, the
first of which is disqualifying on its own:

1. **It turns the customer-facing invite flow into an admin-granting path.**
   `POST /organizations/{orgId}/members` and `POST /organizations/{orgId}/invites`
   are `requireAuth()` + *"role is owner or admin"* — nothing more. If staff-org
   membership meant platform admin, then any staff-org admin could grant platform
   admin through the ordinary org UI: at the `write` rate limit (10/15min, not
   `sensitive`), with **no `admin_audit` entry**, and — via invites — **to an
   arbitrary email address**, since `OrgInviteRecordSchema` is email-keyed. A
   compromised staff session would escalate through a customer feature that has
   no idea it is load-bearing for platform security.
2. **It reintroduces Firebase on the auth path.** Membership is uid-keyed
   (`organizations/{orgId}/members/{userId}`, plus the denormalized
   `orgMemberships` map on `UserRecord`). Checking it means DID → Firebase uid →
   Firestore read — precisely the bridge § 3.3 skips and the property § 11 is
   built to preserve.
3. **`currentOrg` is switchable context, not an authorization fact.**
   `POST /users/switch-org` rewrites that claim on demand. Admin-ness must never
   depend on which org an operator is currently "in" — so even in a membership
   model the check could only ever be on *membership*, never on `currentOrg`.
   That distinction is easy to get wrong and expensive to get wrong.
4. **Orgs are a billing construct.** `tier` sits alongside Stripe fields on the
   record. This used to default to `business` — the entry *paid* tier — so a
   staff org would have landed in the tier-reconciliation set as a fake paid
   customer. The default is `free` as of 2026-08-13, which defuses that
   particular objection; orgs written before the flip still carry `business` and
   are still the reconciliation set (`docs/tech-debt.md`, "Org tier billing
   reconciliation").

#### The shape

- The **staff org exists**, `ownerId` = the master account's user, and its
  identity is the master DID. It is the org the console acts *as*, and the entity
  the audit log names.
- **`ADMIN_DIDS` remains the gate** (§ 3.4). Unchanged: env-sourced, fail-closed,
  no network call, no Firebase.
- **New: `system: true` on `OrganizationRecord`.** Customer-facing
  `/api/v1/organizations/*` handlers refuse every mutation against a system org —
  no member add, no role change, no invite, no delete — returning 403. This is a
  small change to existing handlers and it closes hole #1 by construction rather
  than by convention. **Worth doing even if the admin console is never built**,
  because "the Vox Pop org" will exist as a brand account regardless, and it
  should not be administrable through a customer endpoint.
- The org's member list is therefore the **roster of record for display**; the
  allowlist is the **capability**. They describe different things on purpose, and
  membership changes happen out-of-band exactly as grants do.

#### Where this converges

The user-facing version of this idea is right — it is just blocked on uid-keying,
which the Firebase exit removes. Once org membership can be **DID-keyed**, the
staff org's member list can *become* the allowlist: `requireAdmin()` checks
membership-by-DID, `ADMIN_DIDS` shrinks to a single bootstrap entry for the
owner, and roles finally mean something (`admin` = full console, `member` =
read-only screens). That is the right end state, it needs no new concepts beyond
what § 3 and this section already establish, and it is sequenced after the
Firebase exit rather than before it because doing it now would mean building the
membership check twice — once uid-keyed, once DID-keyed.

**Decided (2026-08-10): DID-keyed membership lands for *all* orgs, not as a
system-org special case.** This is the larger job and the honest one, and it
resolves the "Organization identity" question
[`drafts/identity-roadmap.md`](drafts/identity-roadmap.md) marks DEFERRED —
orgs become AT-Proto entities with their own DID, rather than pure groupings
whose members are Firebase uids. Consequences worth naming before anyone starts:

- **`OrganizationMemberRecord.userId` becomes DID-keyed**, and the member
  subcollection is keyed by DID rather than uid. So is the denormalized
  `orgMemberships` map on `UserRecord`.
- **Invites are email-keyed today** (`OrgInviteRecordSchema.email`) and would
  need a DID-or-email acceptance path — a member can be invited by email but
  joins as a DID.
- **Org DIDs are decided** ([`organizations.md`](organizations.md) § 5): each org
  gets a minted `did:plc` and owns the prompts posted from it. That is the general
  case of what § 3.7 does once for the staff org. (Orgs are still not spaces: each
  prompt's replies get a space.)
- **The staff org is the pilot**, not the exception — it proves the shape with
  one org and no customers before the migration touches real ones.

This decision has since been propagated: `organizations.md` § 5 and
`drafts/identity-roadmap.md` record org identity as decided (2026-10-11).

### 3.8 PDS dependency — what this needs, and what decision (5) needs

We do not run a PDS, and **nothing in this spec requires us to start.** Worth
separating three questions that get conflated, because only the third is
genuinely open.

**Does the console need a PDS? No.** Staff authenticate against whatever PDS
already hosts their AT Protocol account — `bsky.social` today. The OAuth
ceremony is a client concern; we are the client. Running one would change
nothing about § 3.3.

**Does decision (5) — DID-keyed membership for all orgs — need a PDS? No, but it
needs DID *issuance*, which is not the same thing.** An org DID has to resolve;
it does not have to hold a repo. Two flavors, and the choice is a real one that
`future/telecom-identity.md` § 7.1 already flags as undecided:

| | `did:web:<org>.voxpop.audio` | `did:plc:…` |
| :--- | :--- | :--- |
| Infrastructure | **A static file.** We already run exactly this: `infra/did-web/` → Cloudflare Pages → `deploy-did-cloudflare.yml`. Issuing an org DID is adding a JSON document. | Genesis operation signed and published to the PLC directory, plus rotation-key custody. |
| Portability | **Issuer lock-in.** The DID dies with our DNS; an org that leaves cannot take it. | Portable by design — the point of `did:plc`. |
| Enumerability | Non-enumerable (no central directory to scrape). | Public registry. |
| Needs a PDS | No | Not to resolve; yes for the org to hold records. |

**The tension decision (5) inherited — resolved 2026-10-11:** the org DID is the
*authority* for the org's records, and a `did:web` on our domain would make org data
unportable. So org DIDs are **`did:plc`**, with Vox Pop holding
the top rotation key until the org claims it ([`organizations.md`](organizations.md)
§ 5). *Corrected 2026-11-11:* this said "minted by Antiphony". The org's group
host creates the DID (opensocial.fyi for the prototype), and whoever creates it
keeps the rotation key. It
does not block the admin console (the staff org can be `did:web` and be
re-issued later, since nothing depends on its permanence the way post URIs depend
on the app DID's).

Prior art worth noting: `infra/did-web/public/.well-known/did.json` already
declares `#atproto_space_host → https://api.antiphony.dev`. We are already
*pointing at* a custody endpoint without operating a PDS — the app DID resolves
and works. (It said `#atproto_pds` until 2026-08-21, which was a false claim
Antiphony's deploy gate used to require; see `infra/did-web/README.md`.)
Whatever we do for orgs can follow the same shape.

**The one place PDS posture does bite this spec — availability.** Staff login
depends on an external PDS being up. If `bsky.social`'s OAuth is unavailable,
**nobody can reach the admin console** — and the moment that is most likely to
matter is during an incident, which is exactly when the console is wanted. Three
responses, in increasing cost:

1. **Accept it,** and document that the console is not the incident tool of last
   resort — `curl` with a system caller's secret remains the true break-glass path.
2. **A local break-glass credential** — a short-lived token an operator with
   Secret Manager access can mint, admitted by `requireAdmin()` alongside the DID
   check, heavily audited and alarmed on use. Small, self-contained, and it
   removes the third-party dependency from the emergency path without removing it
   from the normal one.
3. **Run a small PDS for staff (and eventually org) accounts only.** The narrow
   version of "become an identity provider" — a handful of accounts, no public
   signup. **See § 3.9 first: this buys less than it looks like.**

**Recommendation: (2).** It is bounded, it is useful regardless of PDS strategy,
and it means the availability of the admin console never depends on a third
party. (3) should be evaluated on org-identity grounds — decision (5) above — not
on the console's behalf; five staff logins is not a reason to operate identity
infrastructure.

### 3.9 Can external accounts authenticate against a PDS we run? No.

The question decides whether (3) above is worth anything, and the answer is
structural rather than a matter of configuration.

**Authentication is bound to the PDS declared in the account's own DID
document.** An atproto OAuth client resolves handle → DID → DID document →
the `#atproto_pds` service endpoint, then fetches
`/.well-known/oauth-protected-resource` from *that* host to discover the
authorization server. So if a staff member's DID document names
`bsky.social`, every correct client runs the ceremony there. A PDS we operate
would hold no credential for that account and no authority over its repo;
there is no configuration that makes an unrelated PDS an authorization server
for someone else's DID. That binding is the point — it is what stops any host
from claiming any identity.

Three consequences, in the order they matter here:

1. **The capability people usually mean, we already have — as a *client*.**
   `apps/web` is a registered atproto OAuth client (`client-metadata.json`), so
   an account on *any* PDS can sign in to Vox Pop today. That is external
   accounts authenticating *to us*, via their own PDS. It needs no PDS of our
   own, and § 3.3 already depends on exactly this.
2. **Option (3) only removes the `bsky.social` dependency if staff accounts are
   actually *migrated* onto our PDS** — create the account on the new host,
   import the repo and blobs, then sign a PLC operation repointing the DID
   document at us. That is a deliberate, key-signed act against a person's
   primary online identity, and asking staff to do it so an internal console
   keeps working is a bad trade. It also swaps a third-party dependency for a
   self-inflicted one: our PDS down means the console is locked out, and now the
   uptime is ours to own. **This is why (2) is the recommendation and (3) is not
   a real alternative for the availability problem.**
3. **The one case where "authenticate against our PDS" is true is identities we
   issue.** If org DIDs are `did:web` documents we publish (§ 3.8), we control
   the `#atproto_pds` endpoint in them, so we *are* the authorization server for
   those identities by construction — the same pattern as the existing app DID.
   That is an argument about org identity, not about staff login, and it is
   entangled with the portability trade in open question #4: an identity we can
   authenticate is an identity the holder cannot take elsewhere.

Worth knowing for later: `com.atproto.server.getServiceAuth` issues short-lived
JWTs signed by the *user's* key, verifiable by anyone who resolves their DID.
That is the mechanism for an external account to prove itself to a service that
does not host it — not a login, but it covers many of the needs that get phrased
as one.

## 4. Where it lives — `admin.voxpop.audio`, one app

**A new `(admin)` route group inside `apps/web`, served on its own hostname
`admin.voxpop.audio`, from the same deployable.** Same app, same build, same CI;
different origin.

```
apps/web/src/app/(admin)/
  layout.tsx          # hostname assertion + server-side gate + admin chrome
  page.tsx            # → Overview
  users/page.tsx
  users/[uid]/page.tsx
  content/page.tsx
  ops/page.tsx
  audit/page.tsx
```

`proxy.ts` enforces the binding both ways: the `(admin)` routes are served
**only** when `Host` is `admin.voxpop.audio`, and `/admin*` on
`inbox.voxpop.audio` 404s. One hostname check, no duplicated app.

### Why a separate origin (and not just `/admin` on inbox)

The deciding argument is **cookie and origin isolation, and it is real here, not
theoretical**: `attachSessionCookies` sets `__session` / refresh with `path: '/'`,
`sameSite: 'lax'`, `httpOnly: true` and **no `domain` attribute** — so the
cookies are *host-only*. A distinct hostname therefore gets a genuinely separate
cookie jar with no code change to how cookies are issued.

What that buys, in order of value:

1. **The creator dashboard's XSS surface stops being an admin compromise.** On a
   shared origin, one injection anywhere in `inbox.voxpop.audio` reaches an
   admin session that can disable accounts and read every creator's canonical
   posts. Different origin, different jar, no reach.
2. **A separate CSP** can be far stricter for five staff users than anything
   shippable to creators.
3. **Cloudflare Access binds per hostname** (§ 3.6). A dedicated host is the
   natural policy unit; carving out a path prefix is fiddlier and easier to
   misconfigure.
4. **It is a much stronger version of § 9's confusion guard.** A different URL in
   the address bar beats a warning strip for "you are not in your own account."
5. **Separate sessions, deliberately.** The operator signs in twice — once as a
   creator on inbox, once as an admin on admin. That is correct: they are
   different capabilities and should not share a session lifetime or a logout.

### Why *not* a separate deployable

The repo already has the pattern and a stated posture for this exact call —
`architecture.md` and `auth-architecture.md` both say the popup-capable auth
origin *"starts as a route/subdomain folded into an existing web product and
only graduates to its own deployable later (same trigger logic as Plan D)."*
The console gets the same treatment. A second deployable would mean a second
Workers project, a second CI job, a second env and secret set, and a duplicated
auth/layout/component wiring — for a five-user tool. Graduate it if a trigger
fires (independent availability during an `apps/web` outage would be the real
one), not on principle.

### What this costs — the honest list

Four small, bounded items:

| Item | Detail |
| :--- | :--- |
| Custom domain | One more on the `apps/web` Worker. The zone is already on Cloudflare. |
| CORS | Add `admin.voxpop.audio` to the BFF's `ALLOWED_ORIGINS`. |
| Hostname routing | The `proxy.ts` check above, plus its two tests. |
| **OAuth client identity** ✅ *(done 2026-08-22)* | `buildAtprotoClientMetadata` derives client id *and* redirect URIs from one base URL, and in AT Protocol OAuth **the client id _is_ the metadata URL**. Served from the admin host, the console is a **distinct OAuth client** with its own redirect URIs. That is a feature, not a workaround — the PDS consent screen names it `Vox Pop Admin` specifically. Every leg of the flow now resolves its origin from the request's `Host` via `resolveAtprotoBaseUrl` (`apps/web/src/lib/atproto/auth.ts` since 2026-11-22, where the client is `@bbthorson/atproto-cf-auth`), and the client is memoized per origin rather than once per process. apps/mobile stays pinned to the dashboard origin: its deep-link redirect URI is registered there and nowhere else. |
| **A door on the console's origin** ✅ *(done 2026-08-22)* | Session cookies are host-only, so a login completed on inbox mints a cookie the console cannot read — the ceremony has to run on the admin origin. But the layout answers `notFound()` rather than bouncing anyone to a sign-in page (§ 3.5), so nothing routes the operator there. `proxy.ts` therefore serves `/login` un-rewritten on the admin host; without it the rewrite resolves to a `(admin)/admin/login` that does not exist and the console has no way in. |

### Sequencing

This followed the Workers cutover ([`docs/archive/apps-web-cloudflare-cutover.md`](../docs/archive/apps-web-cloudflare-cutover.md)). A Worker serving several custom domains and branching on `Host` is
routine. The route group, the BFF
surface, and every gate above are hostname-agnostic, so moving to `admin.voxpop.audio` is a middleware
change plus a DNS record, not a rewrite.
change plus a DNS record, not a rewrite. Note the interim explicitly carries
risk #1 above until it moves.

### The gates, unchanged by any of this

- **`requireAdmin()` in the BFF is the security boundary.** It does not care
  which origin called it. Everything above is defense in depth layered on top.
- **The layout gate is UX** — don't render a shell you can't fill. A bypassed
  layout leaks nothing, because the console is a pure HTTP client of
  `/api/v1/admin/*` like every other surface.
- **It is a route group, not a `/dashboard` subtree**, so it gets its own chrome
  and never inherits `AppLayout`'s creator navigation (§ 9).

**Visual register:** Workspace (per `design-system.md`) with one deviation — see
§ 9.

## 5. API surface

New router at `apps/vox-pop-api/src/adapters/inbound/rest/admin.ts`, mounted at
`/api/v1/admin`. Standard envelope, standard `errorEnvelope(c, …)`, standard
`createAppRoute` OpenAPI annotations, `requireAuth()` + `requireAdmin()` on every
route.

| Method | Path | Rate limit | Notes |
| :--- | :--- | :--- | :--- |
| `GET` | `/admin/overview` | `read` | § 6.1 counters + health |
| `GET` | `/admin/users?q=&cursor=` | `read` | Search by handle, uid, or E.164 phone |
| `GET` | `/admin/users/:uid` | `read` | Composed support view (§ 6.2) |
| `POST` | `/admin/users/:uid/disable` | `sensitive` | Body: `{ disabled: boolean, reason: string }` |
| `POST` | `/admin/users/:uid/erase` | `hourly` | Body: `{ confirm, reason }`; permanent erasure (§ 6.2) |
| `POST` | `/admin/users/:uid/reveal` | `sensitive` | Unmask PII; audited (§ 10) |
| `GET` | `/admin/content?type=&cursor=` | `read` | Recent prompts or replies |
| `POST` | `/admin/content/:postId/visibility` | `sensitive` | Body: `{ hidden: boolean, reason: string }` |
| `GET` | `/admin/reports` | `read` | Open reports grouped by prompt, oldest first ([`docs/moderation.md`](../docs/moderation.md)) |
| `POST` | `/admin/reports/:subjectType/:subjectId/resolve` | `hourly` | Body: `{ action: 'hide' \| 'dismiss', reason }`; closes the subject's open reports |
| `POST` | `/admin/ops/enrichment-sweep` | `hourly` | Proxies the system sweep (§ 6.4) |
| `POST` | `/admin/ops/replies/:postId/reenrich` | `hourly` | Single-reply re-run |
| `GET` | `/admin/ops/processing` | `read` | Antiphony processing health (§ 6.4a); `{ health: null, unavailableReason }` when upstream fails |
| `POST` | `/admin/ops/processing/:postId/redrive` | `hourly` | Body: `{ reason, retryFailed? }`; re-queues Antiphony processing (§ 6.4a) |
| `GET` | `/admin/audit?cursor=` | `read` | § 7 |

Notes on the shape:

- **`sensitive` (5/hr) on every mutation.** These are five-times-a-week actions.
  A limit that low is a real backstop against a compromised admin session and
  will never be hit by legitimate use. `hourly` (20/hr) on ops because draining a
  backlog is legitimately repetitive, and on erase because clearing test
  accounts is too; erase's typed confirmation is its guard against a slip.
- **Cursor pagination**, `{ items, nextCursor }`, matching every other list
  endpoint. No offset paging, no total counts on lists.
- **The admin surface is excluded from the public OpenAPI document.** It is
  internal and carries no stability guarantee — same posture as `/system/*`,
  documented in `docs/system-api.md` rather than the served spec. Since
  `OPENAPI_INFO` is default-secure (every operation requires a bearer unless it
  opts out), the exclusion is by *filter*, not by omission-of-annotation: use a
  plain `Hono` router here, not `OpenAPIHono`, and the routes contribute no
  definitions by construction.

## 6. The screens

### 6.1 Overview

Three bands, top to bottom.

**Band 1 — upstream health.** Two dots, green/red, each with a latency figure:
Antiphony (`GET api.antiphony.dev/health` from the BFF, 2s timeout) and Firestore
(a trivial read). Each degrades independently: an Antiphony timeout must render a
red dot, not a 500 for the whole screen.

**Band 2 — the enrichment pipeline.** The one thing that silently rots, and the
reason this screen is worth building. From `enrichments/replies/items`:

| Tile | Query |
| :--- | :--- |
| Awaiting enrichment | `where('enrichmentStatus','==','pending').count()` |
| Stuck > 1h | same, `+ where('enqueuedAt','<', now-1h).count()` |
| Scored, last 24h | `where('scoredAt','>=', now-24h).count()` |
| Last sweep | most recent `admin_audit` sweep entry, or a sweep-result doc |

`examined: 100, scored: 0` on every pass is the shape of a stuck pipeline, and
`enrichment-sweep.ts` already says it should be visible without a log dive. The
"stuck > 1h" tile is that sentence rendered. It needs a composite index on
`(enrichmentStatus, enqueuedAt)` in `firestore.indexes.json`.

**Band 3 — volume.** *Built 2026-11-12, on § 6.6 rather than on app-layer
shadows.* Antiphony's `getStats` counts for hosted posts (totals, 24h, 7d), one
line for registered remote posts, and the `asOf` time; then a comparison: prompts
and replies at Antiphony (hosted + remote) beside the app layer's reply count
(every `reply_enrichments` row, counted in the pipeline band's own scan) and
the gap between them. The BFF caches the stats for 60s per Worker isolate,
since upstream rate-limits the method; a failed read is not cached and renders
the band as unavailable, never as zeroes, without failing the screen.

Not in the band, on purpose: an **app-layer prompt count** (`prompt_app_state`
is created lazily, so it undercounts, § 6.5, and its gap would mean nothing),
and a **user count** (no existing read counts users; a new one was not worth
adding for a tile). The *proposal as first written* asked for users, prompts and
replies over 24h and 7d from those shadows; § 6.5 explains why those numbers
were approximate.

### 6.2 Users

**Search** by one input, dispatched on shape: `+`-prefixed → phone lookup
(reusing the `ensureUserForPhone` *read* path, never the mint path — the console
must never create an identity as a side effect of a search); `did:` → DID; `@`
or bare → handle prefix; else uid. Handle prefix search uses the existing handles
collection; the rest are direct document reads.

**Detail** (`/admin/users/:uid`) is a composed support view — one BFF call
fanning out to what already exists:

| Section | Source |
| :--- | :--- |
| Identity | `UserRecord` — handle, DID, phone (masked, § 10), createdAt, disabled |
| Orgs | `orgMemberships` on the user record, names hydrated |
| Channels | the existing `/api/v1/users/me/channels` read-model, for this uid |
| Connectors | `connector_config` + last reported `ConnectorStatus` |
| Voicemail | `CallForwardingConfig`, SIP enrichment, dedicated number |
| Activity | `prompt_app_state` docs owned by this uid; recent replies received |
| **Canonical posts** | **Antiphony `GET /posts` asserting this uid as acting actor (§ 6.5) — the creator's real records, as they see them** |
| Screening | count of screening rules (not their contents — § 10) |

Every section degrades to "unavailable" on its own rather than failing the page.
This mirrors the `users-channels.ts` pattern already in the BFF: *degrade this one
channel rather than 500-ing the whole aggregate.*

**Disable** sets `users.status = 'disabled'` and writes an audit entry (it was
designed as Firebase Auth's `disabled` flag, which no longer exists; see the
status note at the top). It is reversible and requires a typed reason.

**Erase** (added 2026-12-10) is the irreversible one. It runs
`apps/vox-pop-api/src/lib/account-erasure.ts`, the same code as
`apps/vox-pop-api/scripts/erase-account.ts`: posts on Antiphony (other people's
replies under the account's prompts go too, unless from a linked AT Protocol
identity), their replies on orgs' group hosts, app state, reply spaces, avatars in
R2, and every Postgres row. Replies a group host hasn't given up yet are counted in
`pendingHostDeletes` and retried hourly. It
lives in the console because erasing posts means calling Antiphony with the
app's DID signing key, which only the BFF Worker holds. The operator types the
account's handle (or uid) and a reason; the BFF refuses the operator's own
account, any account on `ADMIN_DIDS`, and one still holding a dedicated number.
Each step is idempotent, so a run that stops partway (502
`ERASURE_INCOMPLETE`) is pressed again. The earlier objection, that deletion
spanned Firebase Auth, Storage and Firestore, no longer holds: all of that is
Postgres and R2 now, and the erasure covers it.

### 6.3 Content

A reverse-chronological list of recent prompts or replies, with the app-layer
data joined in (author, prompt title, enrichment status, flags), and a detail
drawer with the audio player and transcript. Filters: type, `hidden`, and
`enrichmentStatus`.

The list is driven **from the app layer, not from Antiphony** — `prompt_app_state`
for prompts, `enrichments/replies/items` for replies, both ordered by their own
timestamps, with canonical fields hydrated from Antiphony per page (≤50 ids per
batch, never in a loop — the N+1 rule in `CLAUDE.md` applies here exactly as it
does to `hydratePrompts`). This is a deliberate trade: the app layer's ordering is
*approximately* creation order and can drift from canonical if a write to
Antiphony ever succeeds while its app-layer counterpart fails. For an operator
console, "the last 50 things, approximately" is the right answer at 1% of the
cost of a canonical feed read.

The only mutation is **visibility** (§ 8).

### 6.4 Ops

Two buttons and their last-run results.

- **Run enrichment sweep.** The BFF handler calls its own
  `runEnrichmentSweep()` directly — *not* an HTTP round-trip to
  `/api/v1/system/enrichment/sweep`. Same process, same function; going out and
  back through the shared secret buys nothing and puts `SYSTEM_AUTH_TOKEN`
  on a user-triggered path. Renders the returned counts (`examined` / `scored` /
  `stillPending` / `durationMs`) verbatim; those counts are already the
  operator-facing artifact the sweep was built to produce. Exposes `limit` and
  `concurrency`, the escape hatches `SweepBodySchema` already validates.
- **Re-enrich one reply.** `runReplyEnrichment()` for a single post id, for the
  reply that is stuck while the rest of the pipeline moves. Idempotent by
  construction, so a double-click is wasteful rather than harmful.

Both are audited with their result counts. Nothing else goes here in v1 — this
screen accretes buttons and needs to stay boring.

### 6.4a Processing

Ops is our scoring; Processing is Antiphony's work on the bytes, which is
upstream's to run but ours to notice when it stops. Page:
`apps/web/src/app/(admin)/admin/processing/page.tsx`. Read:
`apps/vox-pop-api/src/lib/processing-health.ts`, over the tenant-scoped
`dev.antiphony.tenant.getProcessingHealth` (contract in `bbthorson/antiphony`,
its processing-health spec).

- **Stage table.** Per stage, how many posts from the last seven days are
  `pending`, `ready`, `failed`, `skipped`.
- **Stuck.** A stage still `pending`, unchanged past the lease plus a margin,
  and no live runner holding it — a lost job. All time, not windowed.
- **Failed.** Posts from the window with a failed stage, and the recorded
  reason. Failures from before Antiphony recorded reasons show none.
- **Redrive** on each listed post, audited as `ops.redrive`. It re-queues what
  is still `pending`; returning `failed` stages to `pending` is a separate tick
  (`retryFailed`), because a failed billable stage spends again when retried.

Upstream failure degrades to a notice, never a 5xx, as on the Overview.

### 6.5 What the Antiphony service token gives us (and what it doesn't)

The BFF authenticates to Antiphony as the `vox-pop` tenant — since
2026-12-03 with a JWT signed by the app DID's key, before that with the
`ANTIPHONY_SERVICE_TOKEN` this section was written against. The tenant's
reach is the same either way. Read against the platform's actual surface
(`bbthorson/antiphony`, `specs/service-auth.md` + `apps/core-api/.../posts.ts`),
here is precisely what that buys the console. This is more than it first looks,
and less than a stats API.

**✅ Per-user canonical visibility — available today, no platform change.**

Two facts combine into a genuinely useful capability:

- `GET /posts/{postId}` and `GET /posts/{postId}/replies` are gated by
  `requireServiceToken()`, **not** `requireAuth()` — tenancy-scoped, with the
  acting actor *optional*. Any post in the `voxpop` tenancy is readable by id
  right now.
- Antiphony's stated v1 non-goal is *"per-actor authorization inside a tenancy
  (the app is trusted for its users)."* So the BFF may assert **any** of our uids
  as `X-Antiphony-Acting-Actor` and receive that user's viewer-scoped projection.

Together: the Users screen (§ 6.2) can show a creator's canonical posts exactly
as that creator sees them — real records, signed audio URLs, lifted transcripts,
viewer state — with no new endpoint on either side. That is the single
highest-value thing the key unlocks, and it lands in P1 rather than "someday."

**Note what this means about the credential.** The service token is already an
act-as-any-user capability over our whole tenancy; the console doesn't create
that power, it just makes it usable through a UI. Two consequences, both already
handled above: the audit log is not optional (§ 7), and the token stays
server-side in the BFF — the browser must never see it, and no admin route may
accept a caller-supplied `originAppId` or acting actor without checking it
against the tenancy first.

**❌ Tenancy-wide totals — not available; the key does not help.**

> **Out of date since 2026-11-11.** Antiphony now serves tenancy-wide counts to
> the service token (§ 6.6). The rest of this subsection is the reasoning from
> before it existed, and its description of the app-layer shadows is still the
> right account of what the BFF can count on its own.

`GET /posts` (the list route) runs `requireAuth()` and returns exactly two
slices: posts authored by the acting actor, or replies whose thread root was
authored by `rootAuthor`. **There is no "all posts in the tenant" query and no
stats endpoint** — I checked the deployed surface, not just the docs. Since
`core-surface.md` deliberately trims Antiphony to *posts + audio only*, a
global-count route is a platform-scope question, not an oversight to route
around.

So Overview's volume band still comes from app-layer shadows, with the same
honest caveats:

- **Users** — exact. `count()` over the users collection.
- **Replies** — effectively exact. Every reply gets an enrichment doc at the
  create seam (`enqueueReplyEnrichment` marks *before* it attempts), so the count
  misses only replies whose enrichment write itself failed.
- **Prompts** — **an undercount.** A prompt with no replies that was never
  archived has no `prompt_app_state` doc at all, so a creator's first ten prompts
  can be invisible to this counter. Label the tile "prompts with activity", not
  "prompts".

### 6.6 The upstream stats endpoint

> **It exists (deployed 2026-11-11, Antiphony contract 0.10.8), and its shape
> differs from the proposal below.** The BFF calls it for the Overview's volume
> band (§ 6.1), through `callAntiphonyXrpc` in
> `apps/vox-pop-api/src/lib/antiphony-xrpc.ts`, cached in
> `apps/vox-pop-api/src/lib/tenant-stats.ts`.
>
> The method is `dev.antiphony.tenant.getStats` on Antiphony's XRPC surface: a
> query with no parameters, authenticated with the service token and no acting
> actor. It answers with the bare body, no envelope:
>
> ```jsonc
> {
>   "posts": {
>     "totals":  { "posts": 0, "prompts": 0, "replies": 0 },
>     "windows": { "last24h": { /* same three */ }, "last7d": { /* same three */ } }
>   },
>   "remotePosts": { /* the same structure */ },
>   "asOf": "2026-11-11T00:00:00Z"
> }
> ```
>
> What differs from the sketch under "Shape":
>
> - **Two blocks, not one.** `posts` counts posts Antiphony holds, `remotePosts`
>   counts registered remote posts (an org's content on its group host,
>   [`organizations.md`](organizations.md) § 5). The proposal's top-level `totals`
>   and `windows` are now inside each. A total across both is the caller's sum.
> - **A remote post's window uses the record's own `createdAt`**, not when Vox
>   Pop registered it, so a backfilled registration doesn't show as today's volume.
> - **It is rate limited to 60 a minute per client IP**, so the BFF caches it
>   rather than calling it on every Overview load.
> - A tenant with nothing gets zeros, not an error.
> - There is a REST twin, `GET /api/v1/stats`, with the same body inside the
>   envelope. New Antiphony calls go over XRPC (decided 2026-11-11), so use the
>   XRPC method.
>
> `@antiphony/shared` 0.14.0 exports the type as `TenantStatsSchema`. The
> drift-detector argument below stands, with one change: compare the app
> layer's prompt count against `posts.totals.prompts` plus
> `remotePosts.totals.prompts` once any org posts exist.
>
> The storage reasoning under "Why it is genuinely small upstream" describes
> Firestore, which Antiphony's implementation may not match; it is kept as the
> argument that was made, not as a description of what was built.

*The proposal as written (2026-08-10), kept for its reasoning:*

Sketched here because § 6.5 is the reason to want it, but it is a change to
`bbthorson/antiphony`, not to this repo.

**The decisive framing: without an upstream endpoint, an exact prompt count is
not expensive — it is unobtainable.** Antiphony exposes no tenancy-wide
enumeration, so there is nothing for a reconciliation job on our side to read.
This is not a build-vs-buy trade; it is the only door.

#### Shape

```jsonc
// GET /api/v1/stats — service-token gated, NO acting actor
{
  "totals":  { "posts": 4182, "prompts": 1204, "replies": 2978 },
  "windows": {
    "last24h": { "posts": 37, "prompts": 4, "replies": 33 },
    "last7d":  { "posts": 291, "prompts": 26, "replies": 265 }
  },
  "asOf": "2026-08-10T14:02:11Z"
}
```

#### Why it is genuinely small upstream

The storage already carries everything it needs. `posts` documents hold
`originAppId`, `kind` (`'prompt' | 'reply'`), `createdAt`, `authorId`, and
`rootAuthorId` — so every number above is a Firestore `count()` aggregation over
an equality-plus-range query that the collection is already shaped for. Six
aggregations, no new fields, no counters to maintain, no backfill.

**One new composite index:** `(originAppId, kind, createdAt)`.
`firestore.indexes.json` there has `(originAppId, authorId, kind, createdAt)` —
author-scoped, so it cannot serve a tenancy-wide query. That one index covers
every variant above.

#### Design constraints, so it stays a stats endpoint

- **Tenancy from the credential, never the request** — the same rule
  `service-auth.md` already applies everywhere. A self-hoster gets their own
  numbers and cannot ask for anyone else's.
- **Counts only. No enumeration, no per-author breakdown, no author lists.**
  This is what keeps it inside `core-surface.md`'s "posts + audio only, zero user
  data" posture: counting posts is posts data. A `topAuthors` field would make it
  a user-data endpoint and should be refused.
- **Fixed windows (24h, 7d), not arbitrary ranges.** An arbitrary-range parameter
  turns a stats endpoint into an analytics API and invites unbounded scans.
- **`asOf` is required in the response** so a caller can show staleness rather
  than implying live truth. Cache with a short TTL if the corpus ever makes the
  aggregations pinch — `count()` bills per index entries matched, so it is cheap
  now and not free forever.

#### The second use, which may matter more than the tile

A true prompt count turns the Overview into a **drift detector**. If Antiphony
reports 1,204 prompts and our app layer knows about 900, that gap is not a
cosmetic discrepancy — it is the measure of how far the app-layer shadows have
diverged from canonical, and § 6.5 explains exactly why a gap is structural
(lazy `prompt_app_state` creation) versus alarming (a write that landed upstream
and failed here). Rendering *both* numbers with the delta is a better tile than
either number alone, and it is the only monitor we would have for that class of
failure — precisely the "correct code, absent data, no error" mode
`enrichment-sweep.ts` was written to catch in the other direction.

That is the argument to take upstream: it is not "we want a number for a
dashboard," it is "the app layer and the platform have no way to notice they
have diverged."

## 7. Audit log

Every mutation writes one document to `admin_audit/{autoId}` **before**
returning, in the same handler:

```typescript
export const AdminAuditRecordSchema = z.object({
    /** The acting admin's verified DID (§ 3) — the identity, not a Firebase uid.
     *  A master-account DID here is legible as a break-glass action. */
    actorDid: z.string().min(1),
    /** Dotted verb: 'user.disable', 'content.hide', 'ops.sweep', 'pii.reveal'. */
    action: z.string().min(1).max(64),
    targetType: z.enum(['user', 'post', 'system']),
    targetId: z.string().max(256),
    /** Operator-typed justification. Required on every mutation. */
    reason: z.string().max(500),
    /** Request id, for joining to Cloud Run logs. */
    requestId: z.string(),
    /** Result summary — sweep counts, previous/next value. Free-form. */
    result: z.record(z.string(), z.unknown()).optional(),
    createdAt: TimestampSchema,
});
```

Rules: append-only (no update/delete path exists, in code or in
`firestore.rules`); reads are themselves unaudited *except* PII reveals (§ 10),
because auditing every GET produces a log nobody reads; a failed audit write
**fails the action** — an unattributable admin mutation is worse than a mutation
that didn't happen.

The Audit screen is a plain paginated table, filterable by actor and action. No
retention policy in v1 (the volume is a few documents a week); revisit at 10k
documents.

## 8. Moderation model

**Takedown is an app-layer visibility flag, not a delete.**

```
prompt_app_state/{postId}.moderation           = { hidden, reason, byUid, at }
enrichments/replies/items/{postId}.moderation  = { hidden, reason, byUid, at }
```

The BFF's composition layer (`composed-reply-view.ts`, the prompt equivalents)
drops or redacts hidden posts on every read path except the admin surface, which
shows them with a badge.

Why a flag and not a canonical mutation:

- **Replies never reach the network anyway.** Per `data-separation.md`, replies
  are private and unpublished; the only reply-derived public datum is an
  aggregate `replyCount`. Hiding a reply at the app layer *is* the complete
  takedown.
- **Prompts are published, and `archive/antiphony-data-model.md` § 8 is explicit** that
  moderation there is atproto **labels**, not a record field — and that labels
  are advisory (client-applied filtering), with hard takedown being a
  PDS/infra-level action. Both of those are Antiphony's concerns, in Antiphony's
  repo. An app-layer flag correctly describes what we can actually guarantee:
  *hidden on Vox Pop's surfaces*.
- **It is reversible**, which for a one-person moderation team is the property
  that matters most.

The UI must say what the flag does, in words, at the point of action: "Hidden
from Vox Pop surfaces. A published prompt may still be visible on the AT Protocol
network." Not a footnote.

## 9. UI

Workspace register — same tokens, same `PanelHeader`, same density (`design-system.md`).
Reuse the dashboard's table, badge, and drawer components wholesale; the console
earns nothing from bespoke UI.

**One deliberate deviation: the admin chrome is visually distinct.** A persistent
top strip in `--warning`, reading `ADMIN — <actor handle>`, on every `(admin)`
route. Once the console is on its own hostname (§ 4) the address bar is the
stronger signal and this becomes the second line of defense rather than the
first — keep it anyway; it is what covers a screenshot, a shared tab, or the
pre-cutover interim at `/admin` on inbox. The failure mode this prevents is an operator, three tabs deep, taking a
destructive action believing they are in their own account. The
console shows other people's data in a layout that otherwise looks exactly like
the creator dashboard; the strip is the cheapest possible defense against that
confusion, and it must not be dismissible.

Destructive actions (disable, hide) use a confirm dialog that requires the reason
field before its submit enables. The reason is not optional anywhere — it is the
field that makes the audit log worth reading six months later.

## 10. PII posture

Admins can see other people's phone numbers, transcripts, and CRM notes. The
posture is **masked by default, reveal is an audited action**:

- Phone numbers render `+1 ••• ••• 4821` (country code + last four). A **Reveal**
  control calls `POST /admin/users/:uid/reveal`, which returns the full value and
  writes a `pii.reveal` audit entry. Support work is served by the last four
  essentially always; the reveal exists for the case that isn't, and its cost is
  a log line.
- **Screening rules show as a count, not contents.** A creator's blocklist is a
  list of people they don't want to hear from — high-sensitivity, and never
  needed to answer an operational question.
- **Reply audio and transcripts are viewable** on the Content screen, unmasked.
  They are the subject of moderation; masking them would defeat the screen. The
  audit log records the moderation action, not the listen.
- **No bulk export.** No CSV button, no "download all users." The console is a
  lookup tool. Making exfiltration require ten thousand clicks is worth more here
  than any convenience an export would buy.

## 11. Firebase-exit posture

Since the console is new code being written while the platform migrates off
Firebase, every piece of it is tagged with what it costs to move. The goal is
that the console is never the reason a migration phase is blocked.

| Concern | Firebase-bound? | Notes |
| :--- | :--- | :--- |
| **Admin identity + login** | **No** | AT Protocol OAuth → BFF-minted EdDSA session JWT (§ 3). Zero Firebase Auth on the admin path, by construction. |
| **Admin allowlist** | **No** | Env var / Secret Manager (§ 3.4). |
| **Console hosting** | Moving anyway | A route group in `apps/web`; rides that app's Workers cutover with no admin-specific work. |
| **Edge gate** | **No** | Cloudflare Access (§ 3.6), available post-cutover. |
| **Canonical post reads** | **No** | Antiphony over HTTP with the service token (§ 6.5). |
| Audit log storage | **Yes** — Firestore | Append-only, low volume. Moves with the rest of the app data; the schema is storage-agnostic and would port to D1 unchanged. |
| Overview counters | **Yes** — Firestore `count()` | Reads app-layer shadows. Same migration as the collections themselves. |
| User disable | **Yes** — Firebase Auth `disabled` | The one action genuinely coupled to Firebase Auth. When identity moves, this becomes "revoke sessions for DID X" and needs re-specifying — flagged, not solved here. |

The pattern: **everything on the authentication and authorization path is
Firebase-free from day one; everything that merely reads app data inherits
whatever that data's migration is.** That is the correct split — auth is what
would be expensive to rebuild, and data movement is happening regardless.

## 12. Testing

Follows `testing-strategy.md` — emulator-backed, no mocks at the Firestore seam.

- **Route tests** (`admin.test.ts`, per the file-per-route-group convention). The
  table that matters most: for every admin route × {no token, session with a uid
  but **no `did` claim**, session whose DID is not in `ADMIN_DIDS`, session with
  an allowlisted DID}, assert 401 / 404 / 404 / 200. Write it as a loop over the
  route list so a new admin route added without a test fails the suite. The
  no-`did`-claim row is the one that matters most — it is what makes an OTP
  responder session unable to reach the admin surface (§ 3.5).
- **Fail-closed on config.** With `ADMIN_DIDS` unset, every admin route 404s.
  Assert it explicitly; this is the behavior a misconfigured deploy depends on.
- **Audit invariant.** A test per mutation asserting exactly one `admin_audit`
  document with the right `actorDid` and action — plus one asserting that a
  *failed* audit write fails the mutation.
- **Seeding.** `seed:dev` sets `ADMIN_DIDS` to a synthetic dev DID and the
  dev-login path mints a session carrying it, so `/admin` works in the local
  stack (`npm run dev:stack`) with no manual step and without a real OAuth
  ceremony.
- **E2E.** One Playwright smoke: dev-login → `/admin` → overview renders → search
  a seeded user → open detail. Plus one asserting a session with no `did` claim
  is redirected off `/admin`.

## 13. Phasing

Each phase is independently shippable and independently useful.

| Phase | Contents | Why this order |
| :--- | :--- | :--- |
| **P0** ✅ *(built 2026-08-20)* | `did` claim on the session JWT; `ADMIN_DIDS` + `requireAdmin()`; `(admin)` route group + gate + chrome; `GET /admin/overview` with health + pipeline bands | The auth boundary and one screen. The pipeline band alone justifies the phase; the auth work is assembly of shipped parts (§ 3.3). |
| **P0.5** *(independent)* | Staff org owned by the master account; `system: true` on `OrganizationRecord`; customer org handlers refuse mutations on system orgs (§ 3.7) | Not a dependency of P0 — and worth shipping even if the console isn't, since the Vox Pop brand org will exist regardless and must not be administrable through a customer endpoint. |
| **P1** | Audit collection + screen; user search + detail **including canonical posts via the service token (§ 6.5)**; disable | Audit lands *with* the first mutation, never after it. The canonical-posts join is what makes the user screen worth opening. |
| **P2** | Content list + detail; visibility flag; composition-layer honoring of `moderation.hidden` | The largest phase — it touches the read paths. |
| **P3** | Ops screen ✅; volume band on Overview ✅ *(2026-11-12)*; PII reveal | Conveniences over an already-working console. |
| **P4** *(code landed 2026-08-22; ops pending)* | ✅ hostname routing, hostname-aware OAuth client identity, `/login` passthrough, BFF CORS entry. ⏳ Custom Domain on the `vox-pop-inbox` Worker + `ADMIN_HOST` set on it; then Cloudflare Access on that host (§ 3.6, § 4) | Neither was a dependency of P0–P3. The Workers cutover gate this row used to name opened when Phase D landed (2026-08-20). What is left is a domain attach and an environment variable — the code is inert until `ADMIN_HOST` is set, so it ships safely ahead of the DNS. |

## 14. Open questions

**Resolved 2026-08-10** — kept here with their answers, since the reasoning is
load-bearing for §§ 3.4, 3.7 and 6.6:

- ~~Master account, or individual staff DIDs?~~ → **Individual staff DIDs**,
  master retained as break-glass only (§ 3.4).
- ~~Does DID-keyed org membership land for all orgs or only system orgs?~~ →
  **All orgs** (§ 3.7). Resolves `identity-roadmap.md`'s deferred org-identity
  question; propagated 2026-10-11 (`organizations.md` § 5).
- ~~What would an upstream `GET /stats` do?~~ → Specified in § 6.6. **Shipped
  upstream 2026-11-11** as `dev.antiphony.tenant.getStats`, in a different shape
  (§ 6.6).

Still open:

1. ~~**Should Overview's volume band exist at all in P3?**~~ § 6.6 landed
   upstream on 2026-11-11, so yes: build it on `getStats`, as a drift detector
   beside the app-layer counts. Built 2026-11-12 (§ 6.1).
2. **Does the enrichment sweep write a result document?** Overview's "last sweep"
   tile needs one; today the counts exist only in the HTTP response and the logs.
   A single `system_state/enrichment_sweep` doc, overwritten each pass, is the
   cheap answer — and it belongs in `enrichment-sweep.ts`, not here.
3. **What does "disable a user" become post-Firebase?** (§ 11.) Today it is the
   Firebase Auth `disabled` flag. Under DID identity it becomes session
   revocation plus a local block, which is a different mechanism with different
   guarantees. Needs re-specifying when identity moves, not now.
4. **What flavor of DID does an org get — `did:web` or `did:plc`?** (§ 3.8;
   answered `did:plc` on 2026-10-11, created by the org's group host.) The
   sub-decision hiding inside decision (5), and the one place the PDS question
   actually bites. `did:web` is issuance machinery we already run; `did:plc` is
   the portable answer and costs key custody. `future/telecom-identity.md` § 7.1
   flags the same trade for a different use case — decide both together.
5. **Break-glass access when the external PDS is down?** (§ 3.8.) Recommended:
   a short-lived, Secret-Manager-minted, heavily-audited local credential, so
   console availability never depends on a third party during an incident.
6. **Impersonation, eventually?** The support case is real, and § 6.5 notes we
   already hold the platform-side capability (the service token can assert any of
   our uids). That makes it *easier* to build and no safer to have. If it
   happens it needs its own spec: time-boxed, audited, reason-required,
   read-only, permanent banner, probably a second admin's approval.
7. **Alerting.** The Overview screen answers "is the pipeline stuck?" only when
   someone opens it. The same `stuck > 1h` query behind a scheduled check that
   emails on breach has a much better duty cycle — a different mechanism, and
   probably a `functions/` concern.

## 15. Related

- [`organizations.md`](organizations.md) — org roles, the *other* "admin"; § 5
  is org identity on AT Protocol, which § 3.7 anticipates for the staff org
- [`auth-architecture.md`](auth-architecture.md) — DID-native creators, the
  session JWT, the atproto OAuth cluster § 3 assembles
- [`drafts/identity-roadmap.md`](drafts/identity-roadmap.md) — `DidAuthAdapter`,
  and the deferred `@x.voxpop.audio` handle-issuance question
- [`infra/did-web/README.md`](../infra/did-web/README.md) — the app DID document
  and why it is deliberately key-less (§ 3.1)
- [`docs/archive/apps-web-cloudflare-cutover.md`](../docs/archive/apps-web-cloudflare-cutover.md)
  — the Workers move § 3.6 and § 11 depend on
- [`data-separation.md`](data-separation.md) — why takedown is a tier-2 flag
- [`archive/antiphony-data-model.md`](archive/antiphony-data-model.md) § 8 — moderation via labels
- `bbthorson/antiphony`: `specs/service-auth.md` (the service-token contract) and
  `specs/core-surface.md` (why there is no stats endpoint) — both read for § 6.5
- [`docs/system-api.md`](../docs/system-api.md) — the `/system/*` surface this
  console deliberately does not expose to the browser
