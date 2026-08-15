---
status: draft
last_validated: 2026-08-14
---

# Firebase → Cloudflare: leaving Google, in the order that makes it cheap

> **Status:** Design. Nothing in this spec is built. The decisions in § 1 are
> made; the schedule in § 4 is proposed; the mappings in § 5–6 are a first pass
> that has been checked against the tree but not executed against a database.
>
> **What this is:** the plan to move the remaining Google-hosted surface —
> `functions/`, the BFF, telephony, and Antiphony's API — onto Cloudflare, and
> to replace Firestore, Firebase Auth, and Cloud Storage with Neon, our own
> JWTs, and R2.
>
> **What this is not:** the `apps/web` cutover. That already happened
> (2026-08-09) and has its own runbook,
> [`docs/apps-web-cloudflare-cutover.md`](../../docs/apps-web-cloudflare-cutover.md).
> **This spec is gated behind that runbook's Phase 6 soak** — do not start
> Phase C below while a rollback to App Hosting is still the standing plan.

---

## 1. The decisions

Four, taken 2026-08-14. Each is separable; none of them requires the others to
be right.

| Concern | Decision | The alternative that lost |
|---|---|---|
| Datastore | **Neon Postgres**, via `@neondatabase/serverless` | Supabase (§ 3), D1, Firestore-over-REST |
| Auth | **Keep `jose`. No framework.** | better-auth, Lucia, Auth.js, Clerk |
| Blobs | **R2** | Supabase Storage, keep GCS |
| Push | **Keep FCM over HTTP v1** for now | Cloudflare Web Push — browser-only, see § 10 |

Two of these are less like migrations than like deletions, which is the reason
this project is smaller than its billing suggests. The auth system was already
rewritten (§ 7). The data access already has a seam (§ 6).

---

## 2. What is actually left of Firebase

Measured against the tree on 2026-08-14, after the social-video deletion of the
same day. **Re-measure before trusting any of these numbers** — they are the
whole basis for the schedule, and they have moved twice already.

### `functions/` — one endpoint left, and it does not need Firebase

| Export | File | Needs a Firebase runtime? |
|---|---|---|
| ~~`onOrgMembershipChanged`~~ | ~~`triggers/organizations.ts`~~ | **Was yes** — Eventarc-backed Firestore trigger, and there is no such thing without Firestore. **Folded into the BFF 2026-08-14** (Phase A step 2); `/triggers` is gone. |
| `audioRendition` + `telephonyAudio` | `http/audioRendition.ts` | **No.** A plain HTTP GET with no trigger semantics. It lives here because it needs ffmpeg, which it would need anywhere. |

That is the entire answer to "do we have to keep using Firebase Functions." No —
and after Phase A step 2 it is no longer even a judgement call: the one export
that genuinely required the runtime is gone, and what remains is an HTTP handler
with an ffmpeg dependency. The residual question is § 9's, about where ffmpeg
runs, not about Firebase.

> **What is actually deployed** (`gcloud run services list --project vox-pop-simple`,
> 2026-08-14) differs from the source tree in two ways that matter here:
>
> | Service | Region | Last deployed |
> |---|---|---|
> | ~~`generatesocialvideo`~~ | us-central1 | **Deleted 2026-08-14.** |
> | `onorgmembershipchanged` | us-central1 | 2026-06-02 — **source deleted 2026-08-14; the service still needs deleting by hand** (see Phase A step 2) |
> | `telephonyaudio` | us-central1 | 2026-07-30 |
> | `vox-pop-api` | us-east4 | current |
> | `vox-pop-telephony` | us-east4 | current |
>
> 1. **`audioRendition` does not exist in production.** Only the
>    `telephonyaudio` alias was ever deployed — the rename from #811 never
>    shipped. Both `TELEPHONY_AUDIO_FUNCTION_URL` and
>    `AUDIO_RENDITION_FUNCTION_URL` must therefore be pointing at
>    `telephonyaudio` today, whatever the names suggest. Verify before § 9.
> 2. **Functions run in `us-central1`; the BFF and telephony run in `us-east4`.**
>    Every reply download and every Twilio `<Play>` already makes a cross-region
>    hop. Not urgent, but it means the current audio latency is not the baseline
>    a Cloudflare move should be measured against.
>
> The two 2026-06-02 timestamps are the deploy-automation gap this repo closed on
> 2026-08-14 — those services ran months behind master. Do not assume the
> deployed behaviour matches the source until after the first automated deploy.

### The BFF — 24 files hold all the Firestore access

`apps/vox-pop-api/src/adapters/outbound/firebase/` is 24 files and ~4,940 lines,
but six of those are 10–15-line service-wiring shims. The substantive surface is
**18 files**.

The raw call counts look worse than the job is: 121 `getAdminDb`, 48
`getAdminAuth`, 46 `FieldValue`, 21 `runTransaction`. Those 121 `getAdminDb`
calls live in **21 files**, 17 of them inside `outbound/firebase/`. Tech-debt
Drift #7 already pushed Firestore out of the inbound REST layer, which is why
this migration has a seam to work behind at all — the route handlers above these
adapters do not know what a `DocumentReference` is and will not change.

### Firestore-distinctive features — thin enough to port mechanically

| Feature | Count | Postgres equivalent |
|---|---|---|
| `FieldValue.serverTimestamp` | 14 | `DEFAULT now()` / `SET x = now()` |
| `FieldValue.delete` | 10 | `SET col = NULL` |
| `FieldValue.increment` | 5 | `SET n = n + $1` |
| `FieldValue.arrayUnion` / `arrayRemove` | 2 / 2 | array ops, or a join table |
| `collectionGroup` | 3 | a plain `WHERE` on the parent key |
| `runTransaction` | 21 | `BEGIN … COMMIT` — strictly easier |
| `onSnapshot` | **0** | — |

**Zero realtime listeners.** The last one was removed deliberately
([`use-badge-counts.ts`](../../apps/web/src/hooks/use-badge-counts.ts)), which
matters more than it looks: Firestore's headline feature is unused, so nothing
in the client depends on push-based data.

### No browser touches Firestore

The only Firebase imports in client code are `firebase/app` and
`firebase/messaging`, both in
[`packages/web-auth/lib/firebase/messaging-client.ts`](../../packages/web-auth/lib/firebase/messaging-client.ts).
`firestore.rules` (233 lines) is defense-in-depth against a client that does not
exist.

> **This is the single most important fact in the spec.** The usual reason a
> Firebase migration is brutal is that authorization lives in security rules and
> the client speaks to the database directly, so the datastore and the client
> have to move together. Here the datastore is a server-side implementation
> detail. The migration is invisible above the adapter layer, and `firestore.rules`
> is deleted rather than ported.

### Telephony is already free

`apps/telephony` depends on `hono`, `pino`, `twilio`, `zod`. `firebase-admin` is
banned by ESLint and every mention in the tree is a comment explaining the ban.
It is portable to a Worker today, independent of everything else here.

### Antiphony

`bbthorson/antiphony` (separate repo, `api.antiphony.dev`) carries
`firebase-admin`, `ffmpeg-static`, and 12 `getSignedUrl` calls, on Cloud Run
behind Cloudflare with an origin lock already in place. It has the same two
problems as this repo — a document store and a transcoder — and should follow
the same order. It is out of scope for the phases below except where noted;
that repo is authoritative for its own plan.

---

## 3. Why not Supabase

Supabase is a good product and the wrong shape for this codebase. Its value is
the bundle: Postgres + GoTrue auth + storage + realtime + RLS, replacing the
Firebase bundle piece for piece. **We have already thrown away the pieces that
bundle would replace.**

| Supabase piece | Worth here |
|---|---|
| Realtime | **Nothing.** No `onSnapshot` remains. |
| RLS | **Nothing.** No client touches the database. |
| GoTrue auth | **Negative.** We mint our own tokens (§ 7); adopting GoTrue re-adds a dependency we have nearly finished removing. |
| Storage | **Worse than R2.** Audio is the bandwidth, and R2 has no egress fee. |
| Postgres | **Real, but not exclusive.** Neon and D1 offer the same thing. |

What is left is "a hosted Postgres," which Neon also is, without adding an AWS
round trip to every Worker query. Supabase's Firebase-migration tooling is aimed
squarely at apps that use Firebase from the client — the case this app is not.

**Neon over D1**, on the grounds that D1's SQLite dialect and single-region
writes are constraints we would be accepting for no benefit we can currently
name. Revisit if the query pattern turns out to be overwhelmingly read-local;
D1 remains the more Cloudflare-native answer and would remove the last
non-Cloudflare vendor.

---

## 4. Sequencing

Ordered so that every phase is independently shippable and the risky one comes
last. Phases A and B strictly *reduce* surface and can land while the `apps/web`
Phase 6 soak is still running. **C and D must wait for it.**

### Phase A — finish emptying `functions/` (days)

1. ~~Delete the social-video callable.~~ **Done 2026-08-14.** The
   `generatesocialvideo` Cloud Run service was deleted by hand the same day
   (the deploy workflow runs without `--force`, so it would otherwise have kept
   `deploy-functions` red). Nothing left here.
2. ~~**Fold `onOrgMembershipChanged` into the BFF.**~~ **Done 2026-08-14.** The
   rebuild now runs inline in
   [`org-membership-sync.ts`](../../apps/vox-pop-api/src/adapters/outbound/firebase/org-membership-sync.ts),
   called from the four membership write paths in
   `organizations-dependencies.ts` (org creation, `saveMember`,
   `updateMemberRole`, `deleteMember`). The Firebase Auth half went into
   `user-auth.ts` as `syncOrgClaims`, because the
   `vox-pop/no-firebase-data-access` ESLint rule confines the Auth SDK to that
   module — a boundary § 7 depends on.
   - *Behaviour change accepted deliberately:* the trigger caught writes from
     any source, including a console edit. The inline call does not. The BFF is
     the only writer, so this is a correctness improvement.
   - *Not transactional, and cannot be.* Firebase Auth is not enrolled in a
     Firestore transaction, and the sync reads back the member docs it
     summarizes — which a transaction cannot see mid-flight. It runs after the
     write commits, awaited. "Inline and immediate" rather than "eventual" is
     the real gain.
   - *Still best-effort.* Failures log and swallow, as the trigger did: the
     membership write has already committed, so rejecting would fail the
     caller's request for something that did happen. The residual risk is
     unchanged from the trigger — a failed sync on member REMOVAL leaves a
     stale `orgs` claim until the next membership change. This is why claims are
     a cache and routes authorize off `getMemberRole`. **Worth revisiting** if
     claims ever become authoritative.
   - *One latent bug fixed in passing:* the trigger's hand-written `VALID_ROLES`
     admitted `viewer`, which `UserRecordSchema.orgMemberships`
     (`enum(['owner','admin','member'])`) rejects — so a viewer membership wrote
     a map that fails validation on read. The allow-list is now derived from
     that schema. Unreachable today (no writer creates viewer members), but the
     two can no longer drift.
   - **Deploy ordering.** Ship the BFF *before* removing the trigger from a
     deployed `functions/`. Both are idempotent — they compute the same map from
     the same source — so an overlap window is harmless, whereas the reverse
     order leaves a gap with no writer. The trigger's source is already deleted
     here, so the deployed `onorgmembershipchanged` Cloud Run service now needs
     the same by-hand deletion `generatesocialvideo` got:
     `gcloud run services delete onorgmembershipchanged --project vox-pop-simple --region us-central1`.
3. **Move `audioRendition` to a container.** See § 9. Once it lands elsewhere,
   delete `functions/`, `deploy-functions.yml`, `functions/scripts/`, and the
   `functions` stanza in `firebase.json`.

**Exit:** `functions/` does not exist. One deploy system retired.

**Where this stands:** steps 1 and 2 are done, so `functions/` is down to a
single plain HTTP endpoint and **nothing left in it needs a Firebase runtime**.
Step 3 is the whole remainder, and it is the ffmpeg question in § 9 — not a
Firebase question at all.

### Phase B — telephony to a Worker (days)

Nothing blocks this. `apps/telephony` is already Firebase-free by ESLint rule and
has four runtime dependencies. Port it as a Worker with `nodejs_compat`, validate
on `*.workers.dev`, cut the Twilio webhook URL over, keep the Cloud Run service
running as rollback exactly as `apps/web` did.

**Why do this before the hard part:** it proves Hono-on-workerd with real
production traffic, a real third-party webhook, and zero data-layer risk. If
something about the runtime is going to surprise us, this is where it should.

**Exit:** a second Cloud Run service retired, and a known-good Hono/Workers
pattern to copy.

### Phase C — Neon, behind the adapter seam (weeks)

The real work. § 5 and § 6.

Strategy is **strangler, not big-bang**: stand up Neon, port adapters in
dependency order behind their existing interfaces, dual-write where a rollback
window is wanted, and cut reads over per-adapter. The route handlers do not
change. Neither do the Zod schemas.

**Exit:** no `firebase-admin` import in `apps/vox-pop-api`, enforced by ESLint
the way Drift #7's boundary is.

### Phase D — the BFF to a Worker (days, once C lands)

Nearly free after C: Hono runs on workerd natively, and `firebase-admin` — the
one dependency that does not — is gone. This is the phase that closes the
cross-cloud hop the `apps/web` cutover opened.

### Phase E — Antiphony

Separate repo, same order, its own decisions. Note the coupling: the BFF calls
`api.antiphony.dev` for canonical posts and audio blobs, so a change to how
Antiphony signs blob URLs is a change to this repo's audio path. The open "audio
storage + signing ownership" question in
[`specs/archive/stream4-forward-plan.md`](../archive/stream4-forward-plan.md)
should be settled before, not during.

---

## 5. Schema mapping

Every Firestore path the BFF's adapters touch, and where it goes. Types are
indicative; the authoritative shapes are the Zod schemas in
[`packages/shared/types/records.ts`](../../packages/shared/types/records.ts),
which stay exactly as they are — see the note at the end of this section.

### Identity and profile

| Firestore | Postgres | Notes |
|---|---|---|
| `users/{uid}` | `users` | PK `uid text`. Today's doc id is the Firebase uid; keep it as the key through the migration and treat re-keying as a separate project. |
| `handles/{handle}` | `handles` | PK `handle citext`, FK → `users.uid`. This exists purely to make handle uniqueness atomic; in Postgres it can collapse into a `UNIQUE` index on `users.handle` — **but do that as a follow-up**, not during the port, because the reservation dance in `user-identity-write.ts` is subtle. |
| `users/{uid}/private_data/sip` | `user_sip` | 1:1. Could be columns on `users`; kept separate to mirror the privacy split. |
| `users/{uid}/private_data/fcm` | `fcm_tokens` | 1:N — one row per device, replacing an array field. Fixes `arrayUnion`/`arrayRemove` at the same time. |

### Auth state

| Firestore | Postgres | Notes |
|---|---|---|
| `web_refresh_tokens/{sha256}` | `refresh_tokens` | PK stays the token hash. Needs an index on `uid` for revoke-all, and a TTL sweep — Firestore TTL policies do not exist in Postgres, so this becomes a scheduled `DELETE` (Cron Trigger). |
| `atproto_oauth_states/{key}` | `atproto_oauth_states` | Short-lived. Same TTL note. |
| `atproto_oauth_sessions/{key}` | `atproto_oauth_sessions` | |
| `atproto_handoff_codes/{code}` | `atproto_handoff_codes` | Single-use; `DELETE … RETURNING` is a better fit than the current read-then-delete. |

> **The TTL point generalizes.** Four collections above rely on Firestore TTL
> policies to garbage-collect. Postgres has no equivalent. Budget one Cron
> Trigger and one `DELETE FROM … WHERE expires_at < now()` per table, and write
> it in the same PR as the table — a silently-unbounded session table is the
> obvious way for this migration to go wrong quietly.

### Organizations

| Firestore | Postgres | Notes |
|---|---|---|
| `organizations/{orgId}` | `organizations` | |
| `organizations/{orgId}/members/{uid}` | `organization_members` | PK `(org_id, uid)`. **This is the `collectionGroup` query** — "every membership for this user" becomes `WHERE uid = $1`, and the path-vs-body `orgId` defense in the trigger becomes structurally impossible. |
| `organizations/{orgId}/invites/{id}` | `organization_invites` | |
| `users/{uid}.orgMemberships` (denormalized map) | **delete** | It exists because Firestore cannot join. Postgres can. This is the clearest single win in the mapping. **Nothing in the tree reads this field today** (verified 2026-08-14 — only the schema declares it and `org-membership-sync.ts` writes it), so the port is a deletion, not a migration. |

### App state and enrichment

| Firestore | Postgres | Notes |
|---|---|---|
| `enrichments/replies/items/{postId}` | `reply_enrichments` | PK is the Antiphony post id. |
| `enrichments/people/items/{viewerUid}:{targetUid}` | `person_enrichments` | The composite doc id becomes a composite PK — a strict improvement over string-concatenating a key. |
| `people/{id}` | `people` | |
| `prompt_app_state/{promptId}` | `prompt_app_state` | |
| `user_app_state/{uid}` | `user_app_state` | Voicemail routing. |
| `connector_configs/{id}` | `connector_configs` | |
| `users/{uid}/private_data/screening/rules/{ruleId}` | `screening_rules` | 1:N under `uid`. The intermediate `private_data/screening` doc is pure Firestore path plumbing and disappears. |
| `rate_limits/{key}` | *see note* | **Do not port to Postgres.** A row per request against a transactional database is the wrong instrument. Use Durable Objects or Workers KV. Called from both the BFF and (via `/system/rate-limit/check`) apps/web. |

### Legacy — do not port

| Firestore | Disposition |
|---|---|
| `prompts/{id}`, `replies/{id}` | **Dead.** Canonical posts are Antiphony's. The only writers left are `apps/web/src/app/api/seed/route.ts` and `functions/scripts/backfill-prompt-aggregates.ts`. Do not create these tables; delete the seed route's dependency on them as part of Phase C, and the collections stop existing. |

> **Zod stays the boundary, and does not become the DDL.** It is tempting to
> generate one from the other. Do not: the schemas in `packages/shared` carry
> semantics a generator flattens (`httpsUrl()`, refinements, the
> Record/View/Enrichment split, `toReplyViewPublic`'s strip list). Hand-author
> the DDL, let the DB types be structural, and keep validating at the boundary
> exactly as today. If using Drizzle, this specifically means **not** using
> `drizzle-zod`.

---

## 6. Adapter-by-adapter plan

Ported in dependency order. Each keeps its existing exported interface, so the
callers above do not change and the port is reviewable in isolation.

**Wave 1 — leaves, no dependants.** Small, self-contained, and they prove the
driver, the migration tooling, and the test setup before anything important
depends on them.

| Adapter | LOC | Target |
|---|---|---|
| `fcm-token-store.ts` | 59 | `fcm_tokens` |
| `user-badge-counters.ts` | 47 | `users` counters (`increment` → `SET n = n + $1`) |
| `user-sip-enrichment.ts` | 41 | `user_sip` |
| `prompt-app-state.ts` | 118 | `prompt_app_state` |
| `voicemail-routing.ts` | 147 | `user_app_state` |
| `connector-config-dependencies.ts` | 73 | `connector_configs` |
| `screening-dependencies.ts` | 79 | `screening_rules` |

**Wave 2 — enrichment and CRM.** Independent of identity; larger surface.

| Adapter | LOC | Target |
|---|---|---|
| `reply-app-enrichment-firebase.ts` | 128 | `reply_enrichments`. Note it uses `db.getAll()` for batch reads — becomes `WHERE id = ANY($1)`, which is simpler and one round trip. |
| `person-enrichments-dependencies.ts` | 101 | `person_enrichments` |
| `people-projection.ts` | 164 | `people` |
| `call-forwarding-dependencies.ts` | 67 | (shares `items`; confirm ownership during the port) |

**Wave 3 — auth state.** Self-contained but security-critical; port with the TTL
sweeps in the same change.

| Adapter | LOC | Target |
|---|---|---|
| `refresh-tokens.ts` | 390 | `refresh_tokens`. Rotation + reuse detection is the most delicate logic in the set. Postgres makes it *easier* — reuse detection wants a real transaction — but it needs its own test pass. |
| `atproto-oauth-store.ts` | 327 | the three `atproto_*` tables |

**Wave 4 — identity and orgs.** Last, because everything references `users`, and
because this is where `handles` uniqueness and org membership live.

| Adapter | LOC | Target |
|---|---|---|
| `user-profile-read.ts` | 191 | `users`, `handles` |
| `user-identity-write.ts` | 441 | `users`, `handles`, `organizations`. The largest file and the trickiest: handle reservation is a transaction today and stays one, but a `UNIQUE` constraint does most of the work the reservation doc was doing. |
| `organizations-dependencies.ts` | 272 | `organizations`, `organization_members`, `organization_invites`. Already absorbed `onOrgMembershipChanged` (Phase A step 2, done) — so this port also deletes `org-membership-sync.ts`'s Firestore half and the denormalized `orgMemberships` map, replacing the `collectionGroup` rebuild with a `WHERE uid = $1` join. |
| `user-auth.ts` | 168 | § 7 — Firebase Auth, not Firestore. Port last. |

The six shim files (`*-service.ts`, 10–15 lines each) are re-exports and follow
whatever they wrap.

---

## 7. Auth: almost nothing to do

**The hard part already shipped.** The credential collapse
([`specs/auth-credential-collapse.md`](../auth-credential-collapse.md), complete
2026-08-12) replaced the Firebase session cookie with our own JWTs:

- [`session-jwt.ts`](../../apps/vox-pop-api/src/lib/auth/session-jwt.ts) signs
  Ed25519 session JWTs with `jose`, publishes a JWKS ring at
  `/.well-known/jwks.json`, and supports rotation by `kid` without a coordinated
  redeploy.
- [`session-verifier.ts`](../../packages/bff-client/session-verifier.ts) verifies
  via `createRemoteJWKSet` with no network I/O on the RSC hot path.
- Refresh-token rotation with reuse detection is in `refresh-tokens.ts`.
- There are **zero live `createSessionCookie` calls.** Every remaining mention is
  a past-tense comment.

No auth framework is being adopted. better-auth, Lucia, and Auth.js would each
supply less than the above and require rewriting a layer that works; Auth.js is
additionally Next-shaped, and this auth correctly lives in the Hono BFF.

**What is actually left** is Firebase Auth as a *user directory* — five calls:

| Call | Replacement |
|---|---|
| `createUser` | `INSERT INTO users` |
| `getUser` | `SELECT` |
| `deleteUser` | `DELETE` (+ cascade) |
| `revokeRefreshTokens` | `DELETE FROM refresh_tokens WHERE uid = $1` — we already own this table |
| `setCustomUserClaims` | Largely redundant. `currentOrg` already rides in the session JWT (`session-jwt.ts`); after § 5 drops the `orgMemberships` map, claims have nothing left to carry. |

The identity providers are all ours already: atproto OAuth via
`@atproto/oauth-client-node`, phone OTP over Twilio, and dev-login. Nothing to
replace.

**Two prerequisites, both small:**

1. **Bump `jose` 4 → 6** *before* Phase C, on its own. v4 is two majors behind and
   PR #858 was already a jose/WebCrypto fix on workerd. Do not fold a major
   version bump of the signing library into a data migration.
2. **Decide the uid.** Firebase uids are the PK everywhere. Keeping them is
   correct for the migration; minting our own is a separate, later project. Say
   so explicitly so nobody "improves" it mid-port.

---

## 8. Blobs: GCS → R2

Twelve `getSignedUrl` calls, all in Antiphony (Phase E). R2 supports
S3-compatible presigning, so the shape is preserved.

Audio blobs are **content-addressed**, which makes this unusually safe: the CID
is the key, so migration is a copy with the same object names, and correctness is
verifiable by re-hashing rather than by trusting the copy. Cut over by pointing
the signer at R2 once the copy is complete; the fallback is to leave GCS
readable until the CID set is confirmed.

R2's zero egress is the actual prize — audio is the bandwidth in this product,
and it currently leaves Google's network on every play.

---

## 9. The ffmpeg problem

Workers cannot spawn a subprocess, and both transcode paths do:
`functions/src/services/audioRendition.ts` (webm/opus → mp3) and Antiphony's
`ffmpeg-static` adapters. This is the one requirement Cloudflare's serverless
runtime cannot satisfy at any amount of effort.

`audioRendition` is a *good* candidate for a container despite that, because it
is content-addressed and cached forever: a given CID transcodes once, ever. The
QPS is effectively zero, so a scale-to-zero container costs nothing at rest.

Options, in the order I would evaluate them:

1. **Cloudflare Containers.** Keeps everything under one vendor and one deploy
   system. Verify cold-start behaviour against the Twilio `<Play>` timeout before
   committing — a caller that gives up mid-cold-start turns a cache miss into a
   failed call.
2. **Keep one small Cloud Run service.** Boring, known to work, and the honest
   fallback. One residual GCP dependency is not a failure state.
3. **ffmpeg.wasm in a Worker.** Attractive on paper; the CPU-time limit and the
   bundle size make it a research task, not a plan.

Whichever wins, remember `telephonyAudio` is a **live URL Twilio holds**, not a
deprecated alias — the endpoint's deployed name is its contract. Move it by
adding the new origin and re-pointing `TELEPHONY_AUDIO_FUNCTION_URL` and
`AUDIO_RENDITION_FUNCTION_URL`, never by renaming in place.

And note § 2: `audioRendition` was **never deployed**, so `telephonyaudio` is
not the legacy half of a completed rename — it is the only live endpoint, and
both env vars point at it. That simplifies the move (one origin to cut over, not
two) but it also means the `filename` support added in #811 has never run in
production. Exercise the creator-download path against the new service
explicitly; there is no "it worked before" to fall back on.

---

## 10. Push notifications

Cloudflare's Workers push support is **Web Push/VAPID — browsers only.** It has
no FCM or APNs path, and the client half is `navigator.serviceWorker` /
`PushManager`, which a native app does not have.

`apps/mobile` deliberately registers a **native** FCM token rather than an Expo
push token ([`services/push.ts`](../../apps/mobile/src/services/push.ts)). Native
Android delivery goes through FCM regardless of who hosts the backend — Google
owns that transport.

So: **keep FCM.** It is not lock-in. FCM HTTP v1 is an authenticated HTTPS POST,
callable from a Worker with a service-account token and no `firebase-admin` at
all. The only Firebase-shaped piece is a service account, and swapping
`getMessaging()` for a `fetch` is a contained change to
`reply-notifications.ts` and `fcm-token-store.ts`.

Cloudflare Web Push is worth adopting for the *browser* half if we want to drop
`firebase/messaging` from the client bundle — the last Firebase SDK in the
browser. That is a nice-to-have, not a dependency of anything here.

> Mobile has not launched, so the native side is unusually open. If those apps
> ship as PWAs, Web Push covers everything and FCM leaves too. That is a product
> decision, tracked outside this spec.

---

## 11. What could go wrong

| Risk | Mitigation |
|---|---|
| **Dual-write divergence** during the strangler window. | Port per-adapter with reads cut over last, and keep the window short. Do not run a months-long dual-write. |
| **TTL collections grow unbounded** in Postgres (§ 5). | Cron Trigger + `DELETE` in the same PR as the table. Non-negotiable. |
| **The uid re-keying temptation** mid-migration. | § 7. Firebase uids stay the PK. Re-keying is a separate project. |
| **Rate limiting in Postgres.** | § 5 — it goes to Durable Objects or KV, not Neon. A write-per-request against the primary is a self-inflicted outage. |
| **Antiphony coupling.** | Phase E. Settle blob-signing ownership before either side moves. |
| **Stacking on an unfinished cutover.** | Phases C+ are gated on the `apps/web` Phase 6 soak. The App Hosting backend is still the live rollback path. |
| **`generatesocialvideo` blocks deploys.** | Already true. Delete the service by hand (§ 4, Phase A). |

---

## 12. Rollback

Per-phase, and each is genuinely reversible:

- **A/B (functions, telephony):** the Cloud Run services stay deployed and DNS
  or an env var is the switch, exactly as `apps/web` did it. Restore the URL.
- **C (Neon):** the adapter interface is the seam. A reverted adapter file is a
  reverted migration, provided the dual-write window has not closed. Once reads
  cut over and Firestore writes stop, rollback becomes a restore — so treat
  "stop dual-writing" as the point of no return and mark it explicitly per table.
- **D (BFF to Worker):** same pattern as `apps/web` — keep Cloud Run warm until
  a full traffic cycle has soaked.

---

## Cross-references

- [`docs/apps-web-cloudflare-cutover.md`](../../docs/apps-web-cloudflare-cutover.md) — the completed `apps/web` move. Phase 6 gates this spec.
- [`specs/cloud-functions.md`](../cloud-functions.md) — what `functions/` still holds.
- [`specs/auth-architecture.md`](../auth-architecture.md) — authoritative for the session model § 7 depends on.
- [`specs/data-model.md`](../data-model.md) — the Firestore model § 5 maps from.
- [`specs/data-separation.md`](../data-separation.md) — the three-tier split the enrichment tables preserve.
- [`docs/tech-debt.md`](../../docs/tech-debt.md) — Drift #1 (what is left in `functions/`) and Drift #8 (`apps/web`'s three Admin SDK routes, which Phase C must also clear).
