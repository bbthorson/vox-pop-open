---
status: draft
---

# Spec: Relationship depth — a responder's prompts, one level down

> **Status: draft, 2026-10-15. Phase 1 (§ 4) built 2026-10-24** in
> `apps/web/src/components/features/dashboard/panels/PersonPrompts.tsx`.
> Replying to a contact's prompt (§ 8.2) built 2026-10-24. Revised after review: the drill-in lives **on the Relationships tab**, a handle is the
> qualifying test, the phone/handle pairing has its own section (§6) and a decision: a number is never shown beside a handle, and
> reply-from-dashboard is deliberately undecided (§8).

## 1. The problem

The Relationships tab (`PersonDetailPanel`,
`apps/web/src/components/features/dashboard/panels/PersonDetailPanel.tsx`) is a
dead end. It shows contact info, tags, notes and a timeline of that person's
replies to *my* prompts, and nothing leads further.

Some responders also have a public Vox Pop account: a `handle`, a public
profile, prompts of their own. For them the relationship runs both ways, but
the UI models one direction. To hear what a responder has published I have to
leave the dashboard and find their public profile.

**Goal:** from a relationship, go one level deeper into that person's own
prompts, inside the Relationships tab, and open one to listen.

## 2. What exists today

| Piece | Where | Relevance |
|---|---|---|
| Person row | `EnrichedReplierSchema`, `packages/shared/types/views.ts:639` | `profile.id`, optional `profile.handle`, optional `phoneNumber`. |
| People list | `GET /api/v1/people`, `apps/vox-pop-api/src/adapters/inbound/rest/people.ts:52` | Built from reply rollups. Lifts `phoneNumber` off the user doc for **any** user who has one (`people.ts:115-130`), handle or not. |
| Phone ↔ account | `linkPhoneToUser`, `auth-otp.ts:498` | A phone can be linked to an existing account, so handle + phone coexist on one user. |
| Public prompts by author | `GET /api/v1/prompts/by-author/{authorId}`, `prompts.ts:479` | Exists, public, cursor-paginated, drops archived and operator-hidden prompts. No new backend read needed. |
| Relationships tab state | `?tab=relationships&person=<uid>`, `PeopleClient.tsx`, `AppLayout.tsx` `switchTab` | `person` is the selection; `switchTab` clears tab-scoped params. |
| Phone row | `PhoneContactRow`, `PersonDetailPanel.tsx:445` | Masked, per-visit reveal. |

## 3. Decisions

1. **Drill-in on the Relationships tab.** The Inbox is untouched: it stays
   "replies to my prompts", so unread counts and its `promptId` filter keep
   their meaning. (Supersedes the Inbox-lens design in the first draft.)
2. **Qualifying test is `profile.handle`.** No new field. A user with a handle
   and zero prompts shows nothing (no empty section, no error).
3. **Replying to a contact's prompt happens in the drill-in** (revised
   2026-10-24, §8.2; the first draft said read-only, replies in the Inbox, but
   the Inbox only holds the creator's own prompts). The Relationships tab may
   later grow into a voice-messaging client (§8.3); nothing here should
   preclude that, and nothing here builds it.

## 4. Design

### 4.1 Panel: a "Prompts" section

In `PersonDetailPanel`, for a person with a handle: a **"Prompts"** section
with their 3 most recent prompts (title, age, reply count) from
`GET /prompts/by-author/{profile.id}?limit=3`, and a "See all" row.

Hidden when there is no handle, no prompts, or the fetch fails. It is a
convenience and must never put the panel in an error state.

Query key `['person-prompts', targetUid]`; add a `staleTime` to
`apps/web/src/config/timing.ts` beside `PERSON_REPLIES`. Fetch only when the
person is selected and has a handle.

### 4.2 Drill-in: depth within the tab

"See all" (or a prompt row) pushes a second level inside the Relationships tab:

- URL: `?tab=relationships&person=<uid>&view=prompts`, and
  `&promptId=<id>` for a selected prompt. `view` and the prompt selection are
  tab-scoped params; add them to the list `switchTab` clears in
  `AppLayout.tsx` (the comment there explains the leak that prevents).
  Mind that `promptId` is also read by the Inbox as a filter and by the Prompts
  tab as a selection; use a distinct name (e.g. `theirPromptId`) so neither
  picks it up.
- The list level: that author's live prompts, newest first, `nextCursor`
  pagination, via `adaptPromptPage` (`packages/bff-client/bff-reads.ts`).
- The detail level: title, author, prompt audio player, reply count.
- Header uses `personLabel()` so my private nickname wins. Back goes up one
  level (prompt → list → person); on mobile the existing `onBack` pattern
  applies per level.
- Browser Back/forward must follow the levels, matching the popstate handling
  already in `AppLayout.tsx`.

### 4.3 What does **not** carry into the drill-in

The drill-in is a view of their *public* output. It shows the handle, display
name and avatar, and nothing from the private side of the relationship: no
phone row, no notes, no tags, and no "replied to your prompt" activity. See §6.

## 5. API and shared types

None for the read-only version. `by-author` already returns the composed shape.
If a later change touches a BFF route or a schema one references, regenerate
`apps/vox-pop-api/openapi.json` with `npm run openapi -w @vox-pop/api` in the
same commit (CLAUDE.md § Generated files).

## 6. Security and privacy: phone numbers paired with public accounts

**The new risk.** Today a phone number is shown on a responder who replied
through the phone-verified path, and a handle is shown on an account holder.
These are usually different people. This feature makes "this person has a
public account" a navigable fact. For a user who has *both* (a phone linked to
an account with a handle, `linkPhoneToUser`), the Relationships panel already
puts the private number and the public identity side by side, and the drill-in
would make that pairing richer and more shareable.

Concerns to think through:

1. **Linkage the responder did not choose.** They gave a number to leave a
   voicemail or verify. They did not necessarily agree that the creator can
   tie that number to a public persona (and to everything that persona posts).
   For a creator or podcaster who is publicly known, the number is the
   sensitive half; the pairing converts "a caller" into "this named public
   person's cell number".
2. **Retroactive linkage.** The number was captured while the responder was
   anonymous or lite. If they later add a handle or link the phone to an
   account, the existing contact row silently gains a public identity next to
   the stored number. Nobody re-consented. "Has a handle" can turn true
   without any action on the creator's side.
3. **Aggregation and screen capture.** The panel is a single scrollable pane;
   a screen share or screenshot of a relationship now captures number + public
   identity + prompt history together. The existing mask-until-reveal on the
   phone row (`PhoneContactRow`) is the only mitigation, and it is per-visit
   local state.
4. **Enumeration.** `/people` already returns `phoneNumber` for every
   replier who has one. Any new surface that is keyed off the same row must not
   widen who can read it or add a second path to it.
5. **Lookup by number.** The reverse direction (a creator pasting a number to
   find an account) is out of scope and should stay unbuilt. The drill-in only
   ever goes handle → public prompts, never number → account.

**Decided 2026-10-15: when a handle is present, the number and the email are not
shown.** The creator never sees a phone number or email address alongside a
public identity for the same person. "Contact PII" below means both.
This is enforced **server-side**, at every place the number leaves the BFF to
the prompt owner (see §6.0 for the audit): omit `phoneNumber` and `email`
whenever `profile.handle` is set. Hiding it only in `PersonDetailPanel` would leave it in
the response body, in cached query data and in any other client (apps/mobile).
Consequences:

- It resolves concern 2 (retroactive linkage): when a number-only contact later
  gains a handle, the number (and any email) drops out of the row on the next read, so the
  pairing is never displayed. Nothing needs to record how the identity was
  established.
- It resolves concern 4 (enumeration): the API gets strictly narrower.
- The phone-only case is unchanged: masked, per-visit reveal, because calling
  them back is the point of that contact.
- It changes the shipped behavior of `PhoneContactRow` for handle-holders, so
  it lands as its own change with its own test (handle + phone → no
  `phoneNumber`, handle + email → no `email`, in the response), ahead of or with phase 1. Update the
  `/people` description and regenerate `openapi.json`.
- The server still holds the number (telephony and voicemail use it); this is a
  display and API-exposure rule, not a data deletion.

### 6.1 Prior art: Bluesky Find Friends (Dec 2025)

Bluesky's contact import is the closest public design for tying phone numbers
to public accounts. From
[their announcement](https://bsky.social/about/blog/12-16-2025-find-friends)
and the `app.bsky.contact.*` lexicon docs
([importContacts](https://docs.bsky.app/docs/api/app-bsky-contact-import-contacts),
[verifyPhone](https://docs.bsky.app/docs/api/app-bsky-contact-verify-phone),
[getMatches](https://docs.bsky.app/docs/api/app-bsky-contact-get-matches)):

| Bluesky | Takeaway for us |
|---|---|
| Matching is **mutual and opt-in**: both people must have each other's numbers and both must have enabled the feature. | Our reply capture is one-directional and implicit: the responder never opted into the creator holding the number next to an account. Hiding it when a handle exists removes the part Bluesky treats as requiring consent. |
| **Verify your own number first** (SMS code → one-use JWT → `importContacts`). | Any future number-based feature needs proof of control, never an unauthenticated lookup. Reinforces keeping number → account lookup unbuilt. |
| The match result is a **profile plus the importer's list index**, not the other party's number. | A match reveals an account, never a number. The same shape as our rule: account surfaces show the handle; the number does not travel with it. |
| Numbers stored as **hashed pairs**, key held on a separate hardware device. | Adopted for numbers at rest, with a caveat on what "hashed" can mean here: §11. |
| User can **delete uploaded contacts and opt out**; matches can be **dismissed**. | Suggests a responder-side control and a creator-side "this isn't them" if we ever build linking. Out of scope here. |

Caveats: this is Bluesky's own description plus trade coverage. I could not
open their design RFC (`docs.bsky.app/blog/contact-import-rfc`) from this
environment, and Bluesky doesn't state retention for deleted data or detail what
a matched user can see beyond the match itself. Read the RFC before leaning on
any detail here.

### 6.0 Audit: where the number reaches the creator today

Checked 2026-10-15. Two paths return it; one export path was checked and is
already safe.

| Path | Returns the number? | Action |
|---|---|---|
| `GET /people` (`people.ts:115-130`) | Yes, raw `phoneNumber`, for any user doc that has one. | Omit when `handle` is set. |
| Composed reply reads: `/replies/feed`, reply detail (`composeReplyViews`, `lib/composed-reply-view.ts:104-106`) | Yes, and `email`. For the prompt owner (`isRootAuthor`) `author` is the full `ProfileView` (`ProfileViewSelfSchema` carries `phoneNumber` and `email`, `packages/shared/types/views.ts:107-109`) minus the entitlement cluster, so both ride on every reply. | Strip both in the owner branch, at the seam where the owner/non-owner decision already lives. Without it, the Inbox still shows number + handle together and the People fix is cosmetic. |
| `GET /exports/replies` (`exports.ts`) | **No.** `replier` is `handle \|\| displayName \|\| "caller" + last four digits` (`replierLabel`, `lib/reply-download.ts:26`), and the filename uses the same label. A handle-holder is named by handle only; last four digits appear only for handle-less callers. | None. `exports.test.ts` already covers the caller case. Add a case for handle + phone asserting no digits. |

Email is in scope (decided 2026-10-15): the same full-profile branch carries it,
so the rule above covers it. `GET /people` builds its profile field by field and
does not return email today; keep it that way. The same branch also carries
`lastSeenAt`/`lastActiveAt`; not covered by this decision, worth a separate
look.

Constraints this spec adopts (to be confirmed, not settled):

- **No new exposure.** The drill-in reads only `by-author`, which is already
  public by id. It adds no field to `EnrichedReplier` and no field to the
  people list.
- **Separation in the UI.** The phone row (phone-only contacts) stays masked by
  default and never appears in the drill-in levels. The prompts are never
  labelled with the number or vice versa.
- **No cross-linking in copy or exports.** Don't surface "this is the same
  person as the caller at +1…" in notes, exports (`exports.ts`) or share
  surfaces. Check that the CSV/JSON export doesn't gain a handle column
  beside the phone column as a side effect.

## 7. Phasing

1. Prompts section + drill-in (§4), web only, subject to the §6 decisions.
2. Reply from the Inbox (§8): dashboard recorder over `POST /audio/upload` +
   `POST /replies`; resolve §8.2 first.
3. Mobile parity (`apps/mobile`) after the web interaction settles.

## 8. Replying (decided 2026-10-15: through the Inbox)

**The dashboard can reply, and the place for it is the Inbox**, not the
Relationships drill-in. The Inbox is already where a creator listens to a
thread; replying belongs beside the thing being answered.

### 8.1 What already exists

- `POST /api/v1/replies` (`replies.ts:48`, `createReply`) is documented as
  "Reply to a prompt or another reply". It admits the `creator` audience, writes
  a `dev.antiphony.audio.post` with a `reply` reference to `parentPostId`, and
  supports `Idempotency-Key`. Thread rules are Antiphony's: only the thread's
  participants may reply past the first turn (403 otherwise), so a creator
  replying inside a thread they own is the participant case.
- `POST /audio/upload` accepts a `parentPostId` so the audio lands in the right
  reply space (`audio-upload.ts:35-67`).
- Best-effort recipient notification is already part of `createReply`.

So the BFF write path largely exists. **The gap is the dashboard:** a recorder in
`apps/web` (today `apps/public` owns capture), and wiring it to the two routes
above. Confirm against Antiphony's thread rules before building; that repo is
authoritative.

### 8.2 Decided 2026-10-24, built (phase 1 of replying)

1. **What is replied to: prompts only.** A creator replies to someone else's
   prompt, from the § 4 drill-in's prompt level (Relationships → contact → their
   prompt), not from the Inbox: the Inbox holds replies to the creator's *own*
   prompts, where recording makes no sense. The reply is made with the
   dashboard session, so it is attributed to the creator's account (and DID),
   and lands in the prompt's private reply space, heard only by its author.
   `apps/web/src/components/features/dashboard/panels/ReplyToTheirPrompt.tsx`.
   The drill-in also links out to the contact's public profile and prompt pages.
   Replying from the public page instead signs in by phone, so a creator without
   a linked number would reply as a separate phone-only identity; whether public
   prompts should accept atproto sign-in is a later discussion.
2. **No replies to replies, for now.** A reply's author need not be tied to an
   atproto account, so who a reply-to-a-reply is from and who may hear it are
   undecided. `createReplyOrchestrated` refuses a reply parent on every channel
   (403, `error.code: reply_to_reply_not_supported`). Antiphony would allow a
   thread's two participants to continue; this is Vox Pop's narrower rule.
   Phase 2 designs replying to replies. That also settles how a phone-only
   responder would receive a reply (it needs the stored number, decrypted only
   at send time, § 11).
3. **Tier: ungated** for now. Revisit pricing once prompt replies are in use;
   if gated, follow `docs/feature-gates.md` and enforce on `POST /replies`.
4. **Consent to follow-ups:** to be expressed through spaces, decided later.

### 8.3 Direction, not scope: the Relationships tab as a voice client

The Relationships tab may later become a voice-messaging client (a per-person
conversation view). That is a future direction, not part of this spec. Design
constraints it puts on today's work: keep the drill-in's levels URL-addressable
and per-person, key per-person data on `profile.id` (as `PersonDetailPanel` does
now), and keep sending and listening on the same thread model as the Inbox so
the two views are projections of one conversation rather than two stores.

## 9. Acceptance (phase 1)

- A relationship with a handle and prompts shows a Prompts section; one
  without a handle or prompts shows nothing and no error.
- "See all" opens the list level inside the Relationships tab; selecting a
  prompt opens the detail level with working playback; Back unwinds one level
  at a time, including browser Back.
- The Inbox and Prompts tabs are unaffected; switching tabs clears the new
  params.
- The drill-in levels render no phone number, notes, tags or reply activity.
- Tests: `PersonDetailPanel` section visibility (handle / no handle / no
  prompts / fetch error), and the drill-in navigation, alongside
  `PeopleClient.test.tsx`.
- Add a `docs/features.yaml` entry (CLAUDE.md § Features). Ungated, so no
  `docs/features/` doc.

## 10. Open questions

1. Resolved: export path is already safe (§6.0); composed reply reads are the
   second place the rule must land; email is covered by the same rule.
2. Decided: protect numbers at rest (§11). Open inside it: the key custody
   model, and whether admin phone search survives as exact-match only.
3. Does the §6 review need to extend `docs/SECURITY.md` /
   `docs/security-log.md` before build?
4. Reply from the dashboard: yes, via the Inbox (§8). Open: §8.2 (what is
   replied to, how phone-only responders receive it, tier, consent).
5. Resolved: the pairing is never displayed (handle present → no number).

## 11. Phone numbers and email at rest (decided 2026-10-15; separate workstream)

> **Built for `users`, 2026-10-23.** `apps/vox-pop-api/src/lib/pii-crypto.ts`
> and `apps/vox-pop-api/migrations/0015_users_contact_pii_encrypted.sql`. With one
> user, § 11.4's five deploys collapsed into one migration that drops the
> plaintext columns instead of backfilling them; the owner re-entered their own
> number and email. Keys are Worker secrets (§ 11.6 option 2); no last-four
> column, the masked label decrypts. Still open: org billing and invite emails,
> the user's own forwarding number (§ 11.3), the crypto review (§ 11.6 item 4)
> and the backup purge (§ 11.7).

Decision: stored phone numbers **and email addresses** are protected at rest, by
the same mechanism. This does not block the
Relationships work above, and it should become its own spec and PR series when
it starts. It is written here so the two stay consistent.

### 11.1 "Hash" is not enough on its own

Two facts from the tree drive the design:

- **A plain hash is not protection.** An E.164 number has a tiny keyspace
  (roughly 10^10 values per country); an unkeyed SHA-256 of one is reversed by
  enumeration in minutes. Bluesky's description is a *keyed* scheme (hashed
  pairs, key on a separate hardware device), not a bare hash.
- **The product needs the number back.** Plaintext is read today to send the
  SMS OTP (`auth-otp.ts`), to call a guest back and for the masked-then-revealed
  row on phone-only contacts, to forward calls (`call-forwarding-*`,
  `voicemail-routing.ts`), and to label callers by last four digits
  (`replierLabel`). A one-way hash makes all of those impossible.

So the design is two things per number, not one:

| Purpose | Mechanism |
|---|---|
| **Find / dedupe** ("which account owns this number?") | A **blind index**: `HMAC-SHA256(pepper, e164)` in a `phone_hash` column. Keyed, so a database dump alone can't be enumerated. Replaces the plaintext value in the unique indexes. |
| **Read back** (OTP target, callback, reveal) | **Authenticated encryption** (AES-256-GCM) in a `phone_ciphertext` column, with a key id prefix so keys can rotate. Decrypted only at the few call sites above. |

The pepper and the encryption key are separate Worker secrets, never in the
database, never in a Neon branch, never in `.env.development`.

### 11.2 What this protects against, and what it does not

Protects: a database dump or leaked backup; SQL injection that reads rows; a
Neon branch copied to dev or CI; an admin or analytics query that selects the
column; logs that print a row.

Does not protect: a compromised Worker (it holds the keys) or an operator with
both the database and the secrets. Say so in the security docs rather than imply
more.

### 11.3 Where it lands

From the migration and code references checked 2026-10-15:

- `users.phone_number` and its unique index `users_phone_number_key`
  (`migrations/0004_wave4_identity_orgs.sql:94,155`): the invariant "one number,
  one identity" moves to `phone_hash`. `ensureUserForPhone`,
  `findOrCreateAuthUserByPhone`, `linkPhoneToUser` and
  `bindPhoneToAuthUser` (`lib/ports/bindings.ts`, `adapters/outbound/postgres/
  user-auth.ts`, `user-identity-write.ts`) look up by hash.
- `connector_configs.settings ->> 'phoneNumber'` and
  `connector_configs_telephony_phone_key` (`migrations/0007_telephony_routing_uniqueness.sql`):
  the user's *own forwarding number* is personal data and moves; Vox Pop's
  dedicated Twilio numbers are the company's, not personal, and may stay as is
  (decide, don't assume). `GET /call-forwarding/by-phone` resolves by hash.
- Admin user directory (`admin-user-directory.ts`): phone search becomes
  **exact match only** (hash the query). Partial and prefix search over numbers
  goes away; that is a deliberate loss.
- Rate-limit keys that embed the number (`auth-otp.ts:273`): key on the hash,
  not the raw digits.
- Logging already masks (`maskPhoneNumber`); keep it, and add a lint or test
  that no code path logs a decrypted number.
- **Email** (decided 2026-10-15): same two-column scheme, `email_hash` +
  `email_ciphertext`, normalised (trimmed, lower-cased) before hashing so the
  index is stable. Inventory from the tree: `users.email`
  (`migrations/0004_wave4_identity_orgs.sql:90`), the org billing contact
  (`:248`) and org member emails (`:312`), read through `user-profile-read.ts`,
  `user-identity-write.ts`, `organizations-dependencies.ts` and
  `admin-user-directory.ts`. Email is read back more rarely than a phone number
  (display on the account's own settings, org invites, billing), so most reads
  decrypt only for the owner. Check each org-member read: an invite flow that
  looks members up by email moves to the hash.
- Last four digits: either decrypt to derive, or keep a `phone_last4` column
  (cheap, and it only stores digits we already put in filenames and labels).
  Decide in the spec for this workstream.

### 11.4 Migration shape

Expand, backfill, switch, contract, each its own deploy:

1. Add `phone_hash` and `phone_ciphertext` (nullable), plus the secrets.
2. Write both on every new write; read plaintext still.
3. Backfill existing rows in batches, then verify no row has plaintext without
   a hash. Add the unique index on `phone_hash` before dropping the old one.
4. Switch reads to hash/ciphertext.
5. Drop the plaintext column and the plaintext indexes.

Two traps from the repo's own rules: this is a schema and `package.json`-adjacent
change (regenerate `openapi.json` if any route shape moves, and run
`npm install` if a dependency is added), and the dev stack runs on PGlite with
`dev:stack`, so the local secrets need a committed, clearly fake dev value that
production refuses to start with.

### 11.5 Open questions for that workstream

1. Key custody: Worker secrets first, KMS later (§11.6)? Rotation cadence.
2. Where is plaintext allowed to exist in memory, and how do we prove it is
   never logged?
3. Resolved: existing backups and branches are cleaned out before onboarding
   real users (decided 2026-10-15). This is a launch precondition, not a
   follow-up; see §11.7.
4. Does Twilio's own record of the number change what we promise users?
5. Resolved: email gets the same treatment (§11.3).

### 11.6 Build or buy

Question from the review: is there a Cloudflare service that does this, so we
rely on someone else's implementation? What I could establish (searches on
2026-10-15; I could not open `developers.cloudflare.com` from this environment,
so check current status on the live pages before committing):

| Option | What it gives | What it doesn't |
|---|---|---|
| **Cloudflare Workers Web Crypto** (`crypto.subtle`: AES-GCM, HMAC-SHA-256) | Platform-provided, audited primitives. We never write cipher code. | The *scheme* (columns, key ids, nonces, rotation, blind index) is still ours. |
| **Cloudflare Secrets Store** | Account-level secret storage with a Workers binding; described as open beta, Workers and AI Gateway only. | A store of values, not a KMS: I found no encrypt/decrypt/sign operations, no per-key audit of crypto use. Beta status matters for a root secret. |
| **Plain Worker secrets** (`wrangler secret put`, what `docs/SECURITY.md` already describes for `DATABASE_URL`) | Already in use and understood. | Same limits as above; the key lives in the Worker's trust domain. |
| **Neon / `pgcrypto`** | In-database functions. | Wrong place: the key and plaintext pass through the database, which defeats the point. Not recommended. |
| **A cloud KMS (AWS KMS / Google Cloud KMS) via envelope encryption** | A real KMS: HSM-backed root key that never leaves, per-call audit, rotation, IAM. The Worker holds only wrapped data keys. | An extra network dependency and per-request latency (mitigate by caching unwrapped data keys in isolate memory with a short TTL), a second vendor and credentials to protect. |
| **CipherStash Protect.js / ZeroKMS** | A purpose-built, vendor-maintained field-encryption library with searchable (equality) encryption on Postgres, root key in AWS KMS. | Third-party dependency and a vendor that holds key-service availability over our reads. I found **no** statement that it runs on Cloudflare Workers, and its Postgres search features may need database extensions; Neon support is **unverified**. Treat as a spike, not a plan. |

**Cloudflare does not appear to offer a managed field-encryption or KMS product
for this.** The honest split is: use the platform's crypto primitives (expert
code), put the scheme behind one small module with published test vectors, and
choose where the *root key* lives.

**Recommendation (to confirm):**

1. Implement the scheme once in a single module (`encrypt`, `decrypt`,
   `blindIndex`) over Web Crypto, with a `KeyProvider` seam so key custody can
   change without touching callers. Never roll our own primitives; no new crypto
   dependency unless a spike justifies it.
2. Start with Worker secrets for the keys (the pattern already in
   `docs/SECURITY.md`), and treat a cloud KMS envelope as the next step if the
   threat model in §11.2 needs the key out of the Worker's reach. Do not put a
   root key in Secrets Store while it is beta.
3. Run a time-boxed spike on CipherStash against Neon + Workers before ruling it
   in or out; it is the only option that buys searchable encryption rather than
   building it.
4. Whichever is chosen, get the module reviewed by someone who does applied
   cryptography before it holds production data.

Sources: [Cloudflare Secrets Store](https://developers.cloudflare.com/secrets-store/),
[Cloudflare KV data security](https://developers.cloudflare.com/kv/reference/data-security/),
[CipherStash Protect.js](https://cipherstash.com/docs/sdk/protect/js).

### 11.7 Launch preconditions

Decided 2026-10-15: before real users are onboarded, existing backups and
branches (Neon branches, point-in-time restore history, any exported dumps, CI
and dev databases seeded from production) are cleaned out. Order matters:

1. Land the at-rest scheme (§11.4) and backfill, so no plaintext column remains.
2. Then purge pre-backfill backups and branches; purging first would leave the
   live database as the only copy while it is still plaintext, purging after
   leaves old plaintext reachable.
3. Confirm retention settings so new backups only ever contain the protected
   columns, and that dev and CI branches are created from seeded fixtures
   (`apps/vox-pop-api/src/adapters/outbound/postgres/dev-fixtures.ts`), not from
   production.
4. Record the purge in `docs/security-log.md`, and flip the 2026-10-15 entry
   there and the bullet in `docs/SECURITY.md` to "fixed" only after it is done.

Not covered here: copies outside our control (Twilio's record of numbers,
anything already on a user's own device).
