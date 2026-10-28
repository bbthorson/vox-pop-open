---
status: complete
last_validated: 2026-10-09
---

# Firebase → Cloudflare: leaving Google, in the order that makes it cheap

> **Executed (2026-10-09 note).** Phases A–D are done: every deployable in this
> repo is a Cloudflare Worker (the BFF at `api.voxpop.audio`, `apps/web`,
> `apps/public`, `apps/embed`, `apps/telephony`), app data is in Neon Postgres,
> blobs are in R2, and nothing runs on Cloud Run, App Hosting or Firestore.
> Phase E is Antiphony's, in its own repo. This document is kept **in place**
> rather than moved to `specs/archive/` because ~50 source comments, the
> migrations and the wrangler/eslint configs cite its sections (§ 5 schema
> mapping, § 6 waves, § 8.3 avatars) as the rationale for the code they sit on.
> Read it as history; the status block below is the state as of 2026-08-19 and
> is not maintained.
>
> **Status as of 2026-08-19: Phases A–C are done and Phase D is built.** Only the
> cutover remained — pointing the clients at the Worker, and the soak.
>
> - **Phase A** — `functions/` deleted 2026-08-15.
> - **Phase B** — telephony's Worker is what Twilio calls; its Cloud Run service
>   was deleted 2026-08-19.
> - **Phase C** — **closed 2026-08-19.** Its stated exit was "no `firebase-admin`
>   import in `apps/vox-pop-api` or `apps/web`", and that is now enforced by
>   ESLint in both. All 22 Firebase adapters, `lib/firebase-admin.ts` and the
>   `pick(postgres, firebase)` switch are deleted; the dependency is gone from
>   `@vox-pop/api`.
> - **Phase D** — `apps/vox-pop-api/wrangler.jsonc` and `src/worker.ts` exist and
>   the bundle builds at **792 KiB gzipped**. What is left is operational: the
>   secrets, the `api.voxpop.audio` custom domain, and PR 6's client repoint.
> - **Phase E** — Antiphony, separate repo. Note it has already begun moving
>   independently: `antiphony-core-api` is a Worker and `antiphony-r2-bucket`
>   exists.
>
> The decisions in § 1 are made, and the mappings in § 5–6 have now been executed
> against a real database rather than merely checked against the tree.
>
> § 2's counts were **re-measured 2026-08-15** and several were wrong in a way
> that flattered the estimate — they had counted test files. The corrected
> numbers, and two Firestore-using modules the plan had missed entirely, are in
> § 2. Re-measure again before trusting them; that warning has now paid off
> twice.
>
> **§§ 8–9 were audited the same day and had the same disease**, in the same
> direction: both counted the surface they had a *name* for and missed the rest.
> § 8 sized the blob move off the twelve signed-URL calls, so it saw one object
> store where there are three — and missed the only one that is a row rewrite
> rather than a copy (§ 8.3, avatars). § 9 said the handler "ports unchanged",
> which is true of the code and false of its environment: ffmpeg is not a
> declared dependency, it is inherited from Google's runtime image (§ 9's
> subsection). **The recurring failure is auditing by grep for a known API
> instead of by "what does this code need at runtime."** Neither gap was in the
> tree's blind spot — both were in the plan's.
>
> **What this is:** the plan to move the remaining Google-hosted surface —
> `functions/`, the BFF, telephony, and Antiphony's API — onto Cloudflare, and
> to replace Firestore, Firebase Auth, and Cloud Storage with Neon, our own
> JWTs, and R2.
>
> **What this is not:** the `apps/web` cutover. That already happened
> (2026-08-09) and has its own runbook,
> [`docs/archive/apps-web-cloudflare-cutover.md`](../../docs/archive/apps-web-cloudflare-cutover.md).
> **That gate is now OPEN** — App Hosting was retired 2026-08-15, completing the
> runbook's Phase 6. Phases C and D below are unblocked.
>
> One consequence to carry into them: retiring App Hosting also retired the
> rollback path that made the `apps/web` cutover cheap to reverse. § 12's
> per-phase rollback story is now the only one there is, which raises the value
> of the strangler discipline in Phase C — the adapter seam is the seam, and
> "stop dual-writing" is a genuine point of no return rather than a soft one.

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

> **⚠️ This section is now history, not a plan (2026-08-31).** Phases A–D are all
> complete. `functions/` is retired (#887), the BFF is on a Worker with no
> `firebase-admin` (#912), and the Firestore database, its rules and its indexes
> are deleted (#914). **Nothing in this repo reads or writes Firestore.** What is
> left on GCP is deliberate and small: FCM, the Firebase project that hosts it,
> Secret Manager, and one storage bucket. Read §§ 2–8 for the reasoning that
> produced the migration, not as a description of what is left to do.
>
> The one genuinely open item is **Phase E (Antiphony)**, which is a separate
> repo and carries the still-unsettled "audio storage + signing ownership"
> question.

### `functions/` — one endpoint left, and it does not need Firebase

| Export | File | Needs a Firebase runtime? |
|---|---|---|
| ~~`onOrgMembershipChanged`~~ | ~~`triggers/organizations.ts`~~ | **Was yes** — Eventarc-backed Firestore trigger, and there is no such thing without Firestore. **Folded into the BFF 2026-08-14** (Phase A step 2); `/triggers` is gone from the source — but the **deployed function is still ACTIVE** and needs deleting by hand. See § 9. |
| `audioRendition` + `telephonyAudio` | `http/audioRendition.ts` | **No.** A plain HTTP GET with no trigger semantics. It lives here because it needs ffmpeg, which it would need anywhere. |

That is the entire answer to "do we have to keep using Firebase Functions." No —
and after Phase A step 2 it is no longer even a judgement call: the one export
that genuinely required the runtime is gone, and what remains is an HTTP handler
with an ffmpeg dependency. The residual question is § 9's, about where ffmpeg
runs, not about Firebase.

> **What is actually deployed** (`gcloud run services list --project vox-pop-simple`,
> re-checked 2026-08-15) differs from the source tree in two ways that matter here:
>
> | Service | Region | State |
> |---|---|---|
> | ~~`generatesocialvideo`~~ | us-central1 | **Deleted 2026-08-14.** Gone — confirmed absent 2026-08-15. |
> | `onorgmembershipchanged` | us-central1 | **Still running** (rev `-00004`). Source deleted 2026-08-14; the service still needs deleting by hand — see Phase A step 2. |
> | ~~`telephonyaudio`~~ | us-central1 | rev `-00002`. **Deleted 2026-08-15** with the `telephonyAudio` function record (Phase A step 3). |
> | `vox-pop-api` | us-east4 | rev `-00084` |
> | `vox-pop-telephony` | us-east4 | rev `-00051`, but built from `56f56bcb` (2026-08-09) — it predates the deploy automation and is **months of commits behind master** |
>
> 1. **`audioRendition` does not exist in production — now verified, not
>    inferred.** There is no `audiorendition` service, and *both* env vars point
>    at the one `telephonyaudio` origin:
>
>    | Var | Set on | Value |
>    |---|---|---|
>    | `AUDIO_RENDITION_FUNCTION_URL` | `vox-pop-api` | `https://telephonyaudio-sfvude7xuq-uc.a.run.app` |
>    | `TELEPHONY_AUDIO_FUNCTION_URL` | `vox-pop-telephony` | `https://telephonyaudio-sfvude7xuq-uc.a.run.app` |
>
>    So § 9 has **one origin to cut over, not two** — and the `filename` support
>    from #811 has still never run in production.
> 2. **Functions run in `us-central1`; the BFF and telephony run in `us-east4`.**
>    Confirmed by the `-uc` suffix on the audio URL above against the `-uk` one
>    on telephony. Every reply download and every Twilio `<Play>` already makes a
>    cross-region hop. Not urgent, but it means the current audio latency is not
>    the baseline a Cloudflare move should be measured against — and Phase B
>    widens the gap, since the Worker runs at the edge while this stays in Iowa.
>
> The two 2026-06-02 timestamps are the deploy-automation gap this repo closed on
> 2026-08-14 — those services ran months behind master. Do not assume the
> deployed behaviour matches the source until after the first automated deploy.

### The BFF — 25 files hold all the Firestore access

**Re-measured 2026-08-15.** `apps/vox-pop-api/src/adapters/outbound/firebase/` is
**25 non-test files, 3,177 lines**. Six are 10–15-line service-wiring shims
(`call-forwarding-service.ts`, `connector-config-service.ts`,
`organization-service.ts`, `person-enrichments-service.ts`,
`reply-app-enrichment-service.ts`, `screening-service.ts`), so the substantive
surface is **19 files**.

> **The previous numbers in this section counted test files, and it mattered.**
> They are corrected below. Ported code is production code; a test that mocks
> `getAdminDb` is rewritten by the port, not migrated by it, so counting both
> together inflated the estimate — most of all for Firebase Auth.
>
> | Symbol | Was (incl. tests) | Production code | Incl. tests today |
> |---|---|---|---|
> | `getAdminDb` | 121 | **76** | 125 |
> | `getAdminAuth` | 48 | **10** | 50 |
> | `FieldValue` | 46 | **33** | 45 |
> | `runTransaction` | 21 | **11** | 21 |
> | `collectionGroup` | 3 | **5** | — |
> | `onSnapshot` | 0 | **0** | 0 |
>
> `getAdminAuth` is the one to notice: **10 production call sites, not 48.**
> That is consistent with § 7, which finds only *five distinct* Firebase Auth
> APIs in use — the two sections disagreed, and § 7 was right. The Firebase Auth
> surface is about a fifth of what this section implied.

Those 76 `getAdminDb` calls live in **22 files**, 18 of them inside
`outbound/firebase/`. Tech-debt Drift #7 already pushed Firestore out of the
inbound REST layer, which is why this migration has a seam to work behind at all
— the route handlers above these adapters do not know what a `DocumentReference`
is and will not change.

The four files outside `outbound/firebase/` that call `getAdminDb` are worth
naming, because **two of them were Phase C work that neither § 5 nor § 6 planned
for**:

| File | Status |
|---|---|
| `lib/firebase-admin.ts` | Not a leak — this is where `getAdminDb` is *defined*. |
| `middleware/rate-limit.ts` | Already accounted for: § 5 sends `rate_limits` to Durable Objects or KV, not Postgres. |
| **`lib/pending-uploads.ts`** (241 lines) | Owned the `pending_uploads` collection — parked audio bytes with a 10-minute TTL. **Resolved 2026-08-15**, see below. |
| **`lib/idempotency.ts`** (173 lines) | Owned `idempotency_keys`, a 24-hour TTL'd store, and used `runTransaction`. **Resolved 2026-08-15**, see below. |

Both are added to § 5 below. They mattered more than their size suggests: they
are TTL'd collections, which § 5 flags as this migration's quietest failure
mode, and they sat in `lib/` rather than behind the adapter seam — so Phase C
had to either port them in place or give them adapters first. That was a
decision to take before Wave 1, not to discover during it.

> **Decision, taken and executed 2026-08-15: adapters first.** Both modules now
> reach storage only through ports:
>
> | Port (`apps/vox-pop-api/src/lib/ports/`) | Binding today (`adapters/outbound/firebase/`) |
> |---|---|
> | `PendingUploadStore` | `pending-upload-store.ts` — `pending_uploads` |
> | `StagedAudioStore` | `pending-upload-store.ts` — Cloud Storage `pending/…` |
> | `IdempotencyStore` | `idempotency-store.ts` — `idempotency_keys` |
>
> A pure refactor: same collections, same doc ids, same semantics, callers
> untouched. What it buys Phase C is that the swap is now a new binding plus one
> edited line in `lib/ports/bindings.ts`, and that **the TTL semantics are
> written down as a contract test** (`lib/ports/*.contract.ts`) a KV, R2, or
> Postgres implementation runs against itself — including the two facts most
> easily lost in a port: a lapsed row must never read back with a later expiry,
> and a completed idempotency record stops replaying 24h after the *claim*, not
> after the completion.
>
> `IdempotencyStore` names the **claim** rather than a read and a write, which
> is what lets the Postgres form below (`INSERT … ON CONFLICT DO NOTHING
> RETURNING`) be a straight substitution rather than a rewrite — and makes plain
> that bare KV, having no atomic claim, would need a Durable Object.
>
> The boundary is ESLint-enforced (`vox-pop/no-firebase-data-access` now also
> scopes those two files and `lib/ports/**`), on the Drift #7 principle that a
> convention nobody can grep for decays.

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
`packages/web-auth/lib/firebase/messaging-client.ts` (removed 2026-10-23, when push moved to Expo push and Web Push).
`firestore.rules` (233 lines) is defense-in-depth against a client that does not
exist.

> **This is the single most important fact in the spec.** The usual reason a
> Firebase migration is brutal is that authorization lives in security rules and
> the client speaks to the database directly, so the datastore and the client
> have to move together. Here the datastore is a server-side implementation
> detail. The migration is invisible above the adapter layer, and `firestore.rules`
> is deleted rather than ported.

### Telephony is already free — and is now ported

`apps/telephony` depends on `hono`, `pino`, `twilio`, `zod`. `firebase-admin` is
banned by ESLint and every mention in the tree is a comment explaining the ban.
It was portable to a Worker today, independent of everything else here — and as
of 2026-08-15 it is ported *and deployed*, running on real workerd at
`vox-pop-telephony.bbthorson.workers.dev` with Twilio not yet repointed. See
Phase B for what that took and what it proved.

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

> **The deciding argument, written down 2026-08-16 because the sentence above
> does not carry it: D1 has no interactive transactions.**
>
> It has *batched* statements — a list handed over and run atomically, with
> every statement fixed before the first one executes. That is the same shape as
> Neon's `sql.transaction([…])`, and for most of § 6 it would be sufficient.
>
> Two adapters need more, and they are the two least worth redesigning:
>
> | Adapter | Why a batch cannot express it |
> |---|---|
> | `refresh-tokens.ts` (390 LOC) | Rotation with **reuse detection**: read the token row, decide whether it has been replayed, then write. The second statement depends on the first one's *result*. |
> | `user-identity-write.ts` (441 LOC) | Handle reservation, for the same reason — though a `UNIQUE` constraint does most of the work the reservation document was doing. |
>
> § 6 already flags both as the delicate ones, and says Postgres makes reuse
> detection *easier* rather than merely possible. On D1 the constraint runs the
> other way: reuse detection — a **security** mechanism — would have to be
> restructured around what the database cannot do. That is a materially worse
> trade than a dialect difference, and it is invisible in a comparison pitched at
> "SQLite vs Postgres".
>
> This is also why `lib/neon.ts` exposes two handles rather than one, and why
> `getPool()` exists at all when `getSql()` covers almost everything: see the
> § 4 Phase C note. The smoke test that verified the instance deliberately ran an
> interactive `BEGIN`/`COMMIT`, not just a `SELECT 1`, because that is the
> capability the datastore choice turns on.
>
> **Wave 1 found a third one, before touching either of the two above.**
> `voicemail-routing.ts`'s `setPromptExtension` reads a count and then decides
> whether to insert — a decision on an earlier statement's result, which is
> exactly what a batch cannot express — so it uses `getPool()`. The estimate
> above said "two adapters"; the first wave of seven produced a third, in a file
> nobody had flagged. Interactive transactions are not the rare exception this
> section treated them as, which strengthens the conclusion and weakens the
> confidence of the count.
>
> **Two honest caveats.**
>
> 1. ~~**The dialect half of the original argument is prospective, not
>    measured.**~~ **Partly measured now.** Wave 1 shipped real DDL
>    (`migrations/0001_wave1_leaf_adapters.sql`) and the concrete Postgres
>    features it leans on are: `jsonb` with the `?` has-key operator, used to
>    distinguish "field absent" from "field explicitly null" in two partial-update
>    adapters; `jsonb_object_agg`; partial-unique semantics via `ON CONFLICT`
>    targets; and `= ANY($1::text[])` replacing `db.getAll()`. SQLite has none of
>    the jsonb operator surface in that form. That is no longer an expectation.
> 2. **The case *for* D1 is genuinely strong** and gets stronger as the rest of
>    the migration lands: it removes the last non-Cloudflare vendor, erases the
>    GCP↔AWS hop every query currently pays, and replaces the connection string,
>    its secret, and its IAM grant with a Worker binding. Nothing here is a
>    rejection of Cloudflare-native storage on principle — § 5 already sends
>    `rate_limits` to Durable Objects or KV rather than Postgres, because a row
>    per request against a transactional database is the wrong instrument.
>
> **A second revisit condition, alongside "read-local":** any reconsideration
> should happen **before Wave 3**, not after. Wave 3 is where the auth-state
> adapters land, and they are precisely the ones D1 would force a redesign of —
> so revisiting later means paying that redesign twice rather than choosing it
> once.

---

## 4. Sequencing

Ordered so that every phase is independently shippable and the risky one comes
last. Phases A and B strictly *reduce* surface. **C and D were gated on the
`apps/web` Phase 6 soak; that gate opened 2026-08-15** when App Hosting was
retired, so the ordering below is now a sequencing preference rather than a
hard block.

### Phase A — finish emptying `functions/` (days)

1. ~~Delete the social-video callable.~~ **Done 2026-08-14.** The
   `generatesocialvideo` Cloud Run service was deleted by hand the same day
   (the deploy workflow runs without `--force`, so it would otherwise have kept
   `deploy-functions` red). Nothing left here.
2. ~~**Fold `onOrgMembershipChanged` into the BFF.**~~ **Code merged 2026-08-14;
   deployed and the trigger deleted 2026-08-15** (the deploy was by hand — § 9).
   The rebuild ran inline in `org-membership-sync.ts`, called from the four
   membership write paths in `organizations-dependencies.ts` (org creation,
   `saveMember`, `updateMemberRole`, `deleteMember`). The Firebase Auth half went
   into `user-auth.ts` as `syncOrgClaims`, because the
   `vox-pop/no-firebase-data-access` ESLint rule confines the Auth SDK to that
   module — a boundary § 7 depends on.

   **Both are now deleted** (Wave 4, 2026-08-17). Folding the trigger in was the
   right move for retiring `functions/`, and it bought a year of nothing: the
   denormalized `orgMemberships` map and the custom claim it mirrored existed
   only because Firestore cannot join, and neither was ever read.
   `getOrganizationsForMember` is `WHERE uid = $1` against
   `organization_members`. See § 5's mapping table row for the map, and § 7's
   `setCustomUserClaims` row for the claim.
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
     here, so the deployed `onorgmembershipchanged` now needs the same by-hand
     deletion `generatesocialvideo` got.
   - **The pre-condition was NOT met when first checked, and that ordering
     mattered.** On 2026-08-15 the deployed BFF predated #877 by eight commits —
     Actions had been failing on billing, so the deploy never ran and the trigger
     was the *only* live writer. Resolved by deploying the BFF by hand
     (`docs/manual-bff-deploy.md`) and verifying the sync before deleting; full
     evidence in § 9. **The lesson generalizes: this bullet's "ship the BFF
     first" is not satisfied by the PR merging.** Check `/health` against
     `git rev-parse origin/master`, not the merge log and not the revision date.
   - **Delete the *function*, not the Cloud Run service.** An earlier draft of
     this step said
     `gcloud run services delete onorgmembershipchanged …` — that is what
     produced the two UNKNOWN orphans § 9 had to clean up. For a gen-2 function
     the service is only half the object; removing it leaves the function record
     behind, still listed, permanently UNKNOWN. Use:
     `gcloud functions delete onOrgMembershipChanged --gen2 --region us-central1 --project vox-pop-simple`
     which tears down the record, the service, and the Artifact Registry image
     together. Note the function's **camelCase** name — the lowercase form is
     the service.
3. ~~**Move `audioRendition` to a container.**~~ **Done 2026-08-15, and since
   undone in the best way — see the box below.** `apps/audio-rendition` was a Hono
   service on Cloud Run, with `deploy-audio-rendition.yml` and
   `Dockerfile.audio-rendition`. All three are deleted; the transcoder moved to
   Antiphony.

   The cutover completed the same day: both env vars were repointed
   (`AUDIO_RENDITION_FUNCTION_URL` on `vox-pop-api`,
   `TELEPHONY_AUDIO_FUNCTION_URL` on `vox-pop-telephony` **and** in
   `apps/telephony/wrangler.jsonc`), and `functions/` was deleted.

   > ⚠️ **State as of 2026-08-17, verified against the deployed services — not
   > read off this document.** An earlier revision of this item said the service
   > was "not yet deployed and carries no traffic; `functions/` still serves."
   > **Both halves of that are now wrong, and the second is wrong in the
   > dangerous direction.**
   >
   > `vox-pop-audio-rendition` is deployed in us-east4 and is **the only
   > transcoder in production.** `functions/` has not existed since 2026-08-15,
   > so there is no standby behind it. Both live audio paths depend on it:
   >
   > | Consumer | Var | Serves |
   > |---|---|---|
   > | `vox-pop-api` | `AUDIO_RENDITION_FUNCTION_URL` | creator reply downloads |
   > | `vox-pop-telephony` | `TELEPHONY_AUDIO_FUNCTION_URL` | live Twilio `<Play>` |
   >
   > Deleting it today takes down both. The retirement is **step 4f**, and its
   > runbook was in that app's README, § *Retirement (step 4f)* (deleted with the
   > service in #914) — read it before touching either env var.
   >
   > ✅ **Superseded 2026-08-20 — step 4f is complete and this service is gone.**
   > Antiphony adopted the same transcode service and serves renditions from its
   > own audio route as `?format=mp3`. Both consumers were flipped to it
   > (downloads 2026-08-18, telephony 2026-08-19), the Cloud Run service was
   > deleted 2026-08-19, the app was deleted from this repo in #914, and the
   > two-provider plumbing — both env vars above, plus the fall-through in
   > `buildRenditionDownloadUrl` / `buildRenditionUrl` — came out on 2026-08-20.
   > `ANTIPHONY_RENDITIONS` is the only switch now, and there is nothing behind
   > it: a legacy signed-GCS source degrades to `original` rather than
   > transcoding. **Everything below in this box is history.**
   >
   > 🔴 **It is deployed, but it rejects everything both consumers send it.**
   > `parseSourceUrl` allowlists `storage.googleapis.com` with a
   > `/<bucket>/blobs/…` path, while `AudioEmbedView.url` is now Antiphony's **audio
   > proxy** — a host it refuses, with the blob in a query parameter. Measured
   > `400 Invalid src` on the deployed revision, on both `GET` and the `HEAD` that
   > `isRenditionReady` probes with, and confirmed in `vox-pop-api`'s own logs on a
   > real download. Named mp3 downloads are therefore broken: the route returns
   > `format: 'original'`, and the correctly-composed filename is discarded because
   > `download` on an anchor is ignored cross-origin. **Drift #9** in
   > [`docs/tech-debt.md`](../../docs/tech-debt.md).
   >
   > This **reframes the flip below as a bug fix rather than a provider swap**:
   > there is no working mp3 path to preserve, so "soak the old provider first" is
   > moot, and `--remove-env-vars` rolls back to a broken floor rather than to a
   > good state.
   >
   > ✅ *A worse upstream break masked all of this for a day and is now fixed:*
   > `ANTIPHONY_PUBLIC_BASE_URL` was unset on `antiphony-core-api`, suppressing every
   > post's `embed` so that no audio was reachable anywhere and downloads `404`d
   > before a rendition URL was built (**Drift #10**, closed 2026-08-17). Two
   > commands, not one — the env-var update landed on a revision that received no
   > traffic, because the service was pinned. That trap is written up in the #10 row
   > and is worth reading before any Cloud Run env-var change.
   >
   > Full analysis and repro: the README's
   > § *It is deployed but no longer serving* (deleted with the service in #914).

   > **Update 2026-08-17 — the design decision that blocked 4f is made.**
   > Antiphony adopted this same transcode service and serves renditions from
   > `GET /api/v1/audio?format=mp3`, but it dropped `buildContentDisposition` on
   > adoption (its commit `65dd657`) because it writes to R2 and serves no
   > browser. Repointing the creator download at it would have silently regressed
   > downloads to CID-named files — the one thing that route exists to prevent.
   >
   > Resolved by **the BFF owning the header** (#898):
   > `GET /replies/{postId}/download` returns a `/api/v1/media/{token}` URL on the
   > BFF, which streams the rendition and sets `Content-Disposition` itself
   > (`apps/vox-pop-api/src/adapters/inbound/rest/media.ts`). Filename
   > composition belongs on this side of the seam anyway — a prompt title plus a
   > replier handle are both Vox Pop data — and neither client changed, because
   > both were already built against a URL carrying its own credential.
   >
   > `ANTIPHONY_RENDITIONS=true` switches the provider, and it is read
   > **per-deployable**: setting it on `vox-pop-api` is a separate switch from the
   > same-named flag on `vox-pop-telephony` (#896). **Neither is set.** Both PRs
   > are merged and fully dark.
   >
   > ⚠️ **Do not flip either one yet.** Verified 2026-08-17 by behaviour, not by
   > sha: `api.antiphony.dev` serves `4f07b24` with `backend: firebase`, and
   > `?format=notareal` returns **404 rather than the 400** that `format`-aware
   > code emits — so the parameter is ignored entirely and the route answers with
   > the canonical webm/opus. Flipping today is not a no-op, it is a silent
   > regression: telephony would play ~a minute of static *while reporting
   > success*, and the BFF is worse in one respect — `isRenditionReady`'s HEAD
   > probe passes because the **blob** exists, so it would mint tokens and serve
   > webm bytes labelled `audio/mpeg` under an `.mp3` name, rather than degrading
   > honestly to `original`. Gates and ordering: see the 4f runbook.

   Two things the port changed on purpose, both from the § 9 audit: ffmpeg is now
   an installed-and-asserted dependency rather than an inherited one, and the
   cache goes through a `RenditionCache` port whose GCS binding is one line to
   swap for R2 (§ 8.2) — at which point the service has no Google SDK left in it.
   It also lands in **us-east4**, closing the cross-region hop § 2 flagged.

**Exit:** `functions/` does not exist. One deploy system retired.

> **✅ Exit met in the source tree, 2026-08-15.** `functions/`,
> `functions/scripts/`, `.github/workflows/deploy-functions.yml`, the `functions`
> stanza in `firebase.json` (both the deploy block and the dead `5001` emulator
> port), and the `functions` entry in the root `package.json` workspaces are all
> deleted. `firebase.json` survives — `deploy-rules.yml` and the emulators still
> need it, and it is now that workflow's alone.
>
> **The deployed `telephonyAudio` function is gone too, same day.** The repoint
> is what made that safe: all four consumers — `vox-pop-api`,
> `vox-pop-telephony` on Cloud Run, the telephony Worker, and `wrangler.jsonc` —
> address the extracted service, so the old function was serving nothing.
> Deleted with
> `gcloud functions delete telephonyAudio --gen2 --region us-central1`, the
> spelling this section's own warning insists on: **camelCase, and the function,
> not the service.** It tore down the record, the Cloud Run service, and the
> Artifact Registry image together, and **`gcloud functions list` now returns
> zero items.** Firebase Functions is entirely out of `vox-pop-simple`.
>
> The two orphaned `UNKNOWN` records this section worried about
> (`audioRendition`, `generateSocialVideo`) were already deleted on 2026-08-15
> and did not come back.
>
> **What this gave up, deliberately and with the trade named.** The documented
> rollback was "repoint the env vars back," which needed `telephonyAudio` alive;
> that option no longer exists, and the fallback is now redeploying the extracted
> service. It was taken knowing that every request the new service had served to
> that point was a **cache hit** on the one rendition the old function had already
> produced — `renditions/telephony/bafkreiaizikxq….mp3`, the sole object in the
> cache against 13 source blobs. The ffmpeg transcode path had therefore never
> executed in this service; only the startup probe (`ffmpeg present`) had. An
> attempt to force a cache miss returned 400 (`source fetch failed: 403`) because
> an unsigned blob URL cannot be fetched, and a signed one was not obtainable —
> so a cache *miss* is still unproven, and **the first real inbound call is the
> proof**. Watch it. A 502 there with a 200 on `/health` is the ffmpeg signature;
> check the startup logs for `NO FFMPEG ON PATH`.
>
> Verified immediately after deletion, both response shapes against the surviving
> cached rendition: inline returned `200 audio/mpeg`, 159,077 bytes of real
> `MPEG ADTS layer III`, and the attachment shape returned
> `content-disposition: attachment; filename="my_show.mp3"; filename*=UTF-8''my%20show.mp3`
> — the `filename` support from #811 that had never run in production at all.
>
> One thing the deletion closed for free: every Cloud Run service in the project
> is now in **us-east4**. The cross-region hop § 2 flagged, where every reply
> download and every Twilio `<Play>` detoured through us-central1, is gone.
>
> Three things worth knowing for the next removal of a workspace:
>
> 1. **`git rm -r functions` does not empty the directory.** `node_modules/`,
>    `lib/` and `tsconfig.tsbuildinfo` are gitignored, so they survive — and npm
>    reads what is on disk. Remove the directory for real before touching the lock.
> 2. **npm marks a removed workspace `"extraneous": true` rather than pruning it.**
>    Both `functions` and `functions/bundled-shared` persisted through repeated
>    `npm install --package-lock-only` runs, including in an isolated checkout with
>    no local artifacts at all. They have to be deleted from `packages` explicitly;
>    npm does not re-add them afterwards. That gitignored `bundled-shared`
>    workspace is the same one that has poisoned this lockfile from stale local
>    state before.
> 3. **The lockfile churn is bigger than the change and still correct.** 371
>    deletions: 17 package nodes (`firebase-functions`, `@elevenlabs/elevenlabs-js`,
>    the `@types/express*` cluster it pulled in) plus 25 `"dev": true`
>    reclassifications — `firebase-tools` and `satori` among them — for packages
>    that were production-scoped only because a production workspace wanted them.
>    Verified no platform pruning: the `linux-x64` / `linux-arm64` / `darwin-arm64`
>    / `win32` node counts are byte-identical to `master`, which is the failure
>    this repo has actually hit from regenerating a lock on macOS.

**Where this stands: Phase A is complete, source and deployed.** As of
2026-08-15 `gcloud functions list` returns **zero items** and `functions/` is not
in the tree. All three steps are done, one deploy system is retired, and every
remaining Cloud Run service is in us-east4.

The only thing still owed is *evidence*, not work: the extracted transcoder has
never served a cache miss, so the first real inbound call is what proves ffmpeg
runs there. See the note under step 3.

**Deployed state is now ahead of the last green CI run, not behind it.** The BFF
runs `7fe7112f` (= master) because it was pushed by hand while Actions is
blocked. Anything merged after that is unshipped again until someone repeats the
manual deploy — so keep checking `/health`, and see the warning below.

### Phase B — telephony to a Worker (days) — **deployed 2026-08-15; Twilio repointed, verified 2026-08-17**

Nothing blocked this. `apps/telephony` was already Firebase-free by ESLint rule
and has four runtime dependencies.

**Why do this before the hard part:** it proves Hono-on-workerd with real
production traffic, a real third-party webhook, and zero data-layer risk. If
something about the runtime is going to surprise us, this is where it should.

**What the port actually took:** three files —
[`src/worker.ts`](../../apps/telephony/src/worker.ts) (the entry),
[`wrangler.jsonc`](../../apps/telephony/wrangler.jsonc), and a `browser` block in
[`lib/logger.ts`](../../apps/telephony/src/lib/logger.ts). No route, middleware,
Twilio, or BFF-client code changed. `src/index.ts` and `Dockerfile.telephony`
stay as the rollback path.

**The four runtime questions, all settled empirically against workerd** (via
`wrangler dev`, not inference — each was a candidate for a rewrite that turned
out not to be needed):

| Question | Answer |
|---|---|
| Does the `twilio` SDK work? | **Yes, entirely.** `validateRequest` accepts valid signatures and rejects tampered ones; `twiml.VoiceResponse` emits correct XML; the REST client makes real HTTPS calls and returns a proper `RestException`. Bundle is 536 KiB gzipped. **A rewrite onto `fetch` + WebCrypto was scoped and is not needed.** |
| Do the module-scope `process.env` reads work? | **Yes** — Workers populates `process.env` from vars/secrets *before module evaluation*, so `lookup.ts` / `sms.ts` / `twilio-numbers.ts` see real credentials. This was the highest-risk unknown: those modules degrade to a null client rather than throwing, so an empty env would have silently stopped SMS and returned null line types on a Worker that otherwise looked healthy. |
| Does `pino` work? | **It runs, but silently degrades.** Bundlers resolve pino's `browser` build on workerd, whose default is `console.log(obj, msg)` — dropping `base` (so no `service`), `level`, and `time`, and rendering **`err` as `{}`** because `JSON.stringify(new Error())` is `{}`. Fixed with a `browser.write` that reassembles the Node line shape; Node ignores the block, so one config serves both runtimes. Covered by `lib/logger.test.ts`, since that branch never executes under vitest. |
| `node:crypto` / `Buffer`? | Fine under `nodejs_compat`. |

End-to-end proof on workerd: a correctly-signed `POST /webhooks/sip` returned
200 with real TwiML, a tampered signature returned 403 with the error envelope,
and the outbound BFF call left the Worker and came back. 128 tests, typecheck,
and lint all pass on the Node path.

**Deployed 2026-08-15** to `https://vox-pop-telephony.bbthorson.workers.dev`
(version `b38fbc6f`, 536 KiB gzipped, 49 ms startup), with all four secrets set.
**It carries the live traffic.** Twilio's number `+1 262 810 3616` has
`voice_url = https://telephony.voxpop.audio/webhooks/sip`,
verified against the Twilio console 2026-08-17 and corroborated by a test call at
21:14:39 that reached it. `TELEPHONY_PUBLIC_BASE_URL` in `wrangler.jsonc` is the
workers.dev origin to match, which is required for signature validation, not
cosmetic.

`deploy-telephony.yml` keeps the **Cloud Run** service current, which is now the
standby rather than the live path — so that workflow deploys the thing Twilio does
*not* call. Two consequences, both of which cost a wrong turn on 2026-08-17:

- **Config flips must target the Worker.** `ANTIPHONY_RENDITIONS` is a committed
  var in `wrangler.jsonc` plus a `wrangler deploy`; a `gcloud run services update`
  on `vox-pop-telephony` reports success and changes nothing a caller hears.
- **The Worker is hand-deployed.** Its `/health` reports `sha: "dev"` and
  `deployedAt: null` because no workflow deploys it, so a merged PR is not
  running code until someone runs `wrangler deploy`.

Of the two traps written up in
[`apps/telephony/README.md`](../../apps/telephony/README.md#cloudflare-workers-phase-b--live-the-worker-serves-twilio),
one is closed and one is now the gate:

- **Build identity — closed in code.** `deploy:cf` passes
  `COMMIT_SHA`/`BUILD_TIME` as `--var` off `git rev-parse HEAD` (CLI `--var`
  merges with `vars` rather than replacing them), so the Worker answers
  `/health` with the commit it shipped, as Cloud Run does. Deploy with
  `npm run deploy:cf`, never a bare `wrangler deploy`.
- **`TELEPHONY_PUBLIC_BASE_URL` — verified, and it is still the risk at
  step 2.** A tail of a live request shows `signedUrl()` rebuilding exactly the
  workers.dev origin, so the byte-for-byte match is confirmed ahead of any real
  call. What remains unprovable without the token is whether
  `TWILIO_AUTH_TOKEN`'s *value* matches the account: probes prove it is
  non-empty (the middleware 503s when unset and 403d instead), but a
  wrong-but-non-empty token is indistinguishable from a bad signature. Repoint
  one webhook first and tail it.

**The deployed run also settled the runtime questions on real workerd**, not
just `wrangler dev`: secrets reach module scope, and the logger's `browser`
block preserves `service`/`level`/`time` in production log lines. That is the
evidence Phase D is meant to inherit — see the README for the detail.

**Still remaining:** repoint Twilio, soak a full weekly cycle, retire Cloud Run.

**Exit:** a second Cloud Run service retired, and a known-good Hono/Workers
pattern to copy. The pattern's headline finding for Phase D: **a Hono service
whose only non-portable dependency is `firebase-admin` needs essentially no code
changes to run on workerd** — which is exactly the bet Phase D makes.

### Phase C — Neon, behind the adapter seam (weeks)

The real work. § 5 and § 6.

Strategy is **strangler, not big-bang**: stand up Neon, port adapters in
dependency order behind their existing interfaces, dual-write where a rollback
window is wanted, and cut reads over per-adapter. The route handlers do not
change. Neither do the Zod schemas.

> **✅ Off Phase C's plate — done 2026-08-15.** Drift #8 is closed. The
> paragraphs below are kept for the argument, which still applies to anything
> else that reaches Firestore from a client tier.

**Phase C also had to clear `apps/web`'s Firestore access — tech-debt Drift #8.**
Three dev/test-only routes (`dev-login`, `seed`, `e2e-login`) used the Admin SDK
directly. `docs/tech-debt.md` rated it low priority *as debt*, and on its own
terms that was right: the routes were dev-gated and the dependency was
devDependency-only. But it was a hard blocker *for this migration* — those routes
speak Firestore, so on the day Firestore stops existing they break, and they are
how local dev and e2e get an authenticated session. Left to the end it stops the
Phase C soak rather than a dev's afternoon.

**What actually happened**, done ahead of Phase C rather than inside it:
`dev-login` and `e2e-login` now provision through
`POST /api/v1/system/dev/users` (system-auth **and** emulator-gated;
`docs/system-api.md`), `GET /api/seed` and `apps/web/src/lib/firebase/admin.ts`
are deleted, and the ESLint ban on `firebase-admin` covers all of
`apps/web/src` with no exemptions. `firebase-admin` remains a devDependency for
two standalone Node scripts (`seed-dev-data.mjs`, `apply-cors.js`) that are not
`apps/web` runtime code and do not run on workerd's path.

One correction to what this section assumed: § 5's "do not port" row is **not**
settled by the seed route's deletion. `seed-dev-data.mjs` writes `prompts/` and
`replies/` too, and it is the seeder `npm run dev:stack` actually runs — see
that row.

**Two prerequisites first** — the `jose` 4 → 6 bump and the uid decision, both
in § 7. The third, where `lib/pending-uploads.ts` and `lib/idempotency.ts` live,
was **settled 2026-08-15**: both sit behind ports now, so they enter Wave 1 as
new bindings like everything else (§ 2).

> **✅ Driver and connection config landed 2026-08-15**, ahead of Wave 1 and on
> its own, so the first adapter port is a data question rather than a plumbing
> one. `@neondatabase/serverless@^1.1.0` is a dependency of `@vox-pop/api`, and
> [`lib/neon.ts`](../../apps/vox-pop-api/src/lib/neon.ts) is the Postgres
> counterpart to `lib/firebase-admin.ts`: same lazy, memoized, read-at-call-time
> shape. **No schema, no migrations, no queries, no Postgres bindings** — those
> are Wave 1's.
>
> Four things settled by doing it, each of which would otherwise have been
> re-litigated inside the first adapter port:
>
> | Question | Answer |
> |---|---|
> | HTTP or WebSocket? | **Both, and they are not interchangeable.** `getSql()` is HTTP, one request per statement, and covers almost all of § 6. `getPool()` is a WebSocket session and is required *only* where a transaction is **interactive** — `refresh-tokens.ts` (Wave 3) and `user-identity-write.ts` (Wave 4), both already named above. `sql.transaction([…])` is a real transaction and one round trip, but its statements are fixed before the first runs. |
> | Does this need `ws`? | **No — and adding it would be a mistake.** The driver declares `engines.node >= 19` because it uses the *global* `WebSocket`, which Node 22 and workerd both have. Every pre-Node-19 guide says to install `ws` and set `neonConfig.webSocketConstructor`; doing so would inject a Node-only polyfill into the one service Phase D moves off Node. `assertWebSocketAvailable()` turns the assumption into a loud error instead of a connect timeout. |
> | What happens with no `DATABASE_URL`? | **Nothing — that is the supported state for all of Phase C.** The handles are lazy and read the env at call time, so an unconfigured deployment boots normally; only a caller that actually wants Postgres throws `NeonNotConfiguredError`. A module-scope read would have taken the whole BFF down on boot, since every route pulls in this graph. `isNeonConfigured()` exists for bindings that want to dual-write or fall back during the strangler window. |
> | Where does the secret live? | Secret Manager (Cloud Run) / `wrangler secret put` (Workers), exactly as `SYSTEM_AUTH_TOKEN`. **Deliberately no `.env` scaffold**: the root `.gitignore` blocks `.env*` behind an allow-list, so a template is either invisible to git or becomes a real leak the first time someone "fixes" the ignore rule. `docs/local-dev.md` documents the shell-export path against a personal Neon *branch*. |
>
> Two smaller notes for whoever writes Wave 1. The lockfile moved by **ten lines
> and nothing else** — the driver has zero transitive dependencies, so this is
> not one of the installs that needs the full-diff audit
> `docs/tech-debt.md` warns about. And the connection string is validated only
> for *shape* (`postgres://` / `postgresql://`, non-empty), with the failure
> message built by hand from Zod's issues rather than stringifying the
> `ZodError` — because the value being validated contains a password, and the
> default error quotes it into the logs.

**Exit:** no `firebase-admin` import in `apps/vox-pop-api` *or* `apps/web`,
enforced by ESLint the way Drift #7's boundary is.

> **✅ Phase C closed 2026-08-19.** The exit is met and enforced in both.
>
> Four things worth carrying forward, because each was learned by doing it:
>
> 1. **The switch had to be deleted, not merely stopped.** `lib/ports/bindings.ts`
>    statically imported *both* sides of every `pick()`, so `firebase-admin` was
>    in the bundle whether or not a call reached it. The seam that made the
>    migration safe was, at the end, the thing blocking Phase D — and the cost is
>    § 12's: rollback is now git, not `gcloud run services update`.
>
> 2. **21 of 22 adapters had a Postgres twin before this started.** The one
>    without — `reply-notifications.ts` — never needed one: it is FCM, kept
>    deliberately per § 10, and became an authenticated `fetch` with a
>    `jose`-signed service-account assertion.
>
> 3. **Local development was the unbudgeted half.** Deleting the adapters removed
>    the datastore `npm run dev:stack` ran on. It now runs on PGlite behind a
>    `pglite://` scheme in `lib/neon.ts` — the same engine that has backed every
>    adapter test since Wave 1. A contributor needs Node and nothing else: no
>    JDK, no emulators, no cloud account, and it works offline.
>
> 4. **Several defensive branches became unreachable, and the schema is why.**
>    Five tests were retired rather than ported because each arranged a row
>    missing `uid`, `created_at` or `ciphertext`, and every one of those columns
>    is `NOT NULL`. Postgres enforces at the column what Firestore could only be
>    checked for at the read. The branches stay; the constraints are asserted in
>    their place.

### Phase D — the BFF to a Worker (days, once C lands) — ✅ **COMPLETE (#912)**

Nearly free after C: Hono runs on workerd natively, and `firebase-admin` — the
one dependency that does not — is gone. This is the phase that closes the
cross-cloud hop the `apps/web` cutover opened.

> **✅ Built 2026-08-19; cutover COMPLETE.** (*This read "cutover outstanding" until 2026-08-31.* #912 — "Move the BFF to Cloudflare: delete Firebase, cut over to `api.voxpop.audio`, retire Cloud Run" — did every operational step listed at the end of this block, and `apps/vox-pop-api` now has no `firebase-admin` import at all.) `src/worker.ts` is four lines and
> `wrangler.jsonc` carries nine vars; `wrangler deploy --dry-run` produces
> **792 KiB gzipped** against a 10 MB ceiling. Nothing needed an
> environment-specific branch: with `nodejs_compat` and a compatibility date on
> or after 2025-04-01, Workers populates `process.env` before module evaluation,
> which matters because `lib/ports/bindings.ts` selects its blob stores at
> import.
>
> Nothing in the remaining dependency set works here by accident. The Neon driver
> speaks HTTP/WebSocket rather than raw TCP — chosen for this in § 1, before an
> adapter existed. `jose` and `aws4fetch` are WebCrypto. `twilio` was proven on
> workerd by Phase B against real traffic. `@google/genai` resolves its `browser`
> condition, a fetch-based build with no Node dependencies.
>
> The one genuinely new hazard is `@electric-sql/pglite`: 21 MB, a
> devDependency, and reachable only through a **computed** import specifier that
> bundlers cannot resolve. Two controls, catching different things — a gzip
> ceiling in CI (the symptom, and any other accidental bundle) and a unit test on
> the source (the cause, where someone would "tidy" the specifier into a
> literal).
>
> ~~**What remains is operational, not code:**~~ **All done in #912** — twelve
> `wrangler secret put` calls, attaching `api.voxpop.audio`, then repointing
> `apps/web`, `apps/public`, `apps/embed` and `apps/telephony`. That last step was
> one PR because `NEXT_PUBLIC_VOXPOP_API_BASE_URL` feeds apps/web's CSP
> `connect-src` **at build time** — changing the origin without rebuilding
> CSP-blocks every API call in the dashboard. The prediction held.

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
| `users/{uid}/`**`enrichment`**`/sip` | `user_sip` | 1:1. Could be columns on `users`; kept separate to mirror the privacy split. **This row said `private_data/sip` until Wave 1 read the adapter and found otherwise** (2026-08-16) — it has never been `private_data`. Left visible rather than quietly fixed, because a backfill written from the wrong path finds nothing and reports success. |
| `users/{uid}/private_data/fcm` | `fcm_tokens` | 1:N — one row per device, replacing an array field. Fixes `arrayUnion`/`arrayRemove` at the same time. |

### Auth state

| Firestore | Postgres | Notes |
|---|---|---|
| `web_refresh_tokens/{sha256}` | `refresh_tokens` | PK stays the token hash. Needs an index on `uid` for revoke-all, and a TTL sweep — Firestore TTL policies do not exist in Postgres, so this becomes a scheduled `DELETE` (Cron Trigger). |
| `atproto_oauth_states/{key}` | `atproto_oauth_states` | Short-lived. Same TTL note. |
| `atproto_oauth_sessions/{key}` | `atproto_oauth_sessions` | |
| `atproto_handoff_codes/{code}` | `atproto_handoff_codes` | Single-use; `DELETE … RETURNING` is a better fit than the current read-then-delete. |

> **The TTL point generalizes.** **Six** collections rely on Firestore TTL
> policies to garbage-collect — the four auth-state ones above, plus
> `pending_uploads` and `idempotency_keys`. Postgres has no equivalent. Budget
> one Cron Trigger and one `DELETE FROM … WHERE expires_at < now()` per table,
> and write it in the same PR as the table — a silently-unbounded session table
> is the obvious way for this migration to go wrong quietly.
>
> Note that `pending_uploads` and `idempotency_keys` are pure caches with no
> readers outside their own module, so they are the two best candidates for
> Workers KV instead: KV expires keys natively, which removes the sweep rather
> than reimplementing it. Decide per-table, but do not default all six to
> Postgres out of symmetry.
>
> With the seam in place (§ 2) that reads more sharply: `pending_uploads` is a
> clean KV fit, because its expiry is enforced on read anyway and KV's would be
> pure housekeeping. `idempotency_keys` is **not** — its whole operation is an
> atomic claim, which bare KV cannot do. Postgres or a Durable Object there.

### Organizations

| Firestore | Postgres | Notes |
|---|---|---|
| `organizations/{orgId}` | `organizations` | |
| `organizations/{orgId}/members/{uid}` | `organization_members` | PK `(org_id, uid)`. **This is the `collectionGroup` query** — "every membership for this user" becomes `WHERE uid = $1`, and the path-vs-body `orgId` defense in the trigger becomes structurally impossible. |
| `organizations/{orgId}/invites/{id}` | `organization_invites` | |
| `users/{uid}.orgMemberships` (denormalized map) | **deleted 2026-08-17** | It existed because Firestore cannot join. Postgres can. This was the clearest single win in the mapping. **Nothing in the tree read this field** (verified 2026-08-14 — only the schema declared it and `org-membership-sync.ts` wrote it), so the port was a deletion, not a migration. Exactly one production document carried one. |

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
| `pending_uploads/{id}` | `pending_uploads` | **10-minute TTL.** Audio parked mid-upload, keyed to a staged object. Behind `PendingUploadStore` since 2026-08-15 (§ 2). Short-lived and self-cleaning — a candidate for KV with a native TTL rather than a table, which would delete the sweep instead of writing one. Note the expiry is enforced *on read* by `lib/pending-uploads.ts`, so a backend TTL is garbage collection, not correctness. |
| `idempotency_keys/{uid}:{key}` | `idempotency_keys` | **24-hour TTL**, and the composite doc id becomes a composite PK — which is what `IdempotencyKey` already carries (`{uid, keyHash}`, no concatenation above the store). Behind `IdempotencyStore` since 2026-08-15 (§ 2), whose `claim` is exactly the `INSERT … ON CONFLICT DO NOTHING RETURNING` Postgres does in one statement. Bare KV cannot claim atomically — that would need a Durable Object. |

### Legacy — do not port

| Firestore | Disposition |
|---|---|
| `prompts/{id}`, `replies/{id}` | **Dead.** Canonical posts are Antiphony's. Do not create these tables. Two writers left as of 2026-08-15: `apps/web/src/scripts/seed-dev-data.mjs` (the local dev seeder) and `functions/scripts/backfill-prompt-aggregates.ts`. The third — `apps/web/src/app/api/seed/route.ts` — is **deleted** (Drift #8), but the row used to name it as one of only two, which under-counted: repointing the dev seeder off these collections is still open work for Phase C, and is the one that matters, since it is what `npm run dev:stack` runs at boot. |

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

> **BUILT AND MIGRATED 2026-08-16.** All seven have a Postgres binding in
> `apps/vox-pop-api/src/adapters/outbound/postgres/`, the DDL is
> `apps/vox-pop-api/migrations/0001_wave1_leaf_adapters.sql`, and the choice
> between the two implementations is made in `lib/ports/bindings.ts`.
>
> The schema **is applied** to the live Neon database and the backfill has run:
> 13 `users`, 10 `fcm_tokens`, 1 each of `prompt_app_state`, `user_app_state`
> and `connector_configs`; `user_sip`, `screening_rules` and
> `voicemail_extensions` are empty because Firestore had no such documents.
>
> `npm run verify:wave1:prod` reads all of it back **through the adapters** and
> passes. That check exists because the backfill's own tally reports what it
> attempted, and the interesting failure — `connector_configs.status`, a
> Firestore `Timestamp` that becomes an ISO string inside a `jsonb` column —
> does not throw when it goes wrong. `getConfig` logs and returns null, the
> route serves a 404, and a telephony connector silently unconfigures itself
> with nothing to notice until someone dials the number. It round-tripped to
> the millisecond.
>
> **Remaining: deploy.** Which is what makes the switch live.

| Adapter | LOC | Target |
|---|---|---|
| `fcm-token-store.ts` | 59 | `fcm_tokens` |
| `user-badge-counters.ts` | 47 | `users` counters (`increment` → `SET n = n + $1`) |
| `user-sip-enrichment.ts` | 41 | `user_sip` |
| `prompt-app-state.ts` | 118 | `prompt_app_state` |
| `voicemail-routing.ts` | 147 | `user_app_state` **+ `voicemail_extensions`** — see below |
| `connector-config-dependencies.ts` | 73 | `connector_configs` |
| `screening-dependencies.ts` | 79 | `screening_rules` |

#### The release gate

`DATABASE_URL` was bound to `vox-pop-api` on 2026-08-16 (revision `-00089`,
`secretKeyRef` → `latest` → version 4; that the revision reached Ready is the
proof the IAM grant landed). The deployed code at that point read nothing, so
the binding was inert.

**It stops being inert the moment this code deploys.** `bindings.ts` selects
Postgres whenever `DATABASE_URL` is present, so deploying before the schema
exists points seven adapters at an empty database — and they would not error,
they would read empty and write into the gap. So, in order:

```bash
npm run migrate:prod -w @vox-pop/api -- --dry-run
npm run migrate:prod -w @vox-pop/api
npm run backfill:wave1:prod -w @vox-pop/api -- --dry-run   # look first
npm run backfill:wave1:prod -w @vox-pop/api
# only then deploy
```

The `:prod` variants pull `DATABASE_URL` from Secret Manager themselves. That is
a security property, not a shortcut: the first attempt at this passed the
connection string on the command line, a paste went wrong, and npm echoed the
failed command — password included — into the terminal and into an LLM context.
The Neon password was rotated as a result. **A connection string should never be
something a human types or pastes.**

The backfill does not delete from Firestore, and it is idempotent — but only
*before* the cutover. Re-running it afterwards would overwrite rows written
since with whatever Firestore still holds, which is by then stale.

#### Four things Wave 1 learned that § 5 did not know

1. **`user_sip` reads `users/{uid}/enrichment/sip`, not `private_data/sip`.**
   § 5's mapping table above is wrong and has been corrected in place. The
   adapter always read `enrichment/`; a backfill written from the plan would
   have found nothing and reported success.

2. **`voicemail-routing.ts` needed two tables, not one.** The `digits → postId`
   map became a `voicemail_extensions` table so that its two invariants — one
   extension per prompt, one prompt per extension — are a primary key and a
   unique constraint instead of hand-written checks inside a transaction. The
   Firestore binding's long defence of the map (a reverse query would need a
   composite index; uniqueness would need a transaction) turns out to be
   entirely a set of *Firestore* objections. Same win this section records for
   organization membership.

3. **`user-badge-counters.ts` had to become an upsert**, which is Wave 1's one
   behavioural change. Its `update()`-not-`set()` choice rested on "a missing
   user document means a nonexistent user" — true while Firestore created that
   document at sign-up, and false between Wave 1 and Wave 4, when Postgres has
   no such writer. Wave 4 should revisit it once the identity writer is ported.

4. **No foreign keys to `users` yet.** Same reason: Wave 1 owns two columns on
   that table and Wave 4 owns its lifecycle. An FK to a table nothing yet
   populates would fail for every user who signs up during the strangler window.
   The DDL marks each one `-- WAVE 4:`.

#### The rollback is better than § 12 assumes

`bindings.ts` reads `DATABASE_URL` per call, so **cutover is binding the secret
and rollback is unbinding it** — one `gcloud run services update`, no redeploy,
no code change. § 12 below still describes reverting an adapter file, which was
written before the seam existed. There is no dual-write window to close: exactly
one store is live per deployment, because dual-writing doubles the failure
surface to buy a rollback that unbinding already provides.

The same switch is why `npm run dev:stack` still works untouched — no
`DATABASE_URL` locally means the emulator stack stays entirely on Firebase.

#### On the test setup, which this wave was supposed to prove

The adapter tests run against **a real Postgres in-process** (PGlite, PG 17),
applying the real migration files rather than a fixture schema — see
`adapters/outbound/postgres/testing/harness.ts`. Asserting on mocked SQL strings
was rejected: such a test passes when the query is wrong, passes when the column
is missing, and fails when someone reformats. Wave 1's job was to prove the
driver, the tooling and the test setup, and a mock proves none of the three.
98 new tests; the whole BFF suite is 989.

**Wave 2 — enrichment and CRM.** Independent of identity; larger surface.

> **BUILT 2026-08-16.** All four have a Postgres binding in
> `apps/vox-pop-api/src/adapters/outbound/postgres/`, the DDL is
> `apps/vox-pop-api/migrations/0002_wave2_enrichment_crm.sql`, and the choice is
> made in the same `lib/ports/bindings.ts` switch Wave 1 established — one
> `DATABASE_URL`, read per call, so `wave1Store()` became `selectedStore()`
> rather than gaining a `wave2Store()` beside it.
>
> Three of the six `*-service.ts` shims are gone, absorbed into `bindings.ts`
> for the reason Wave 1 gave: a per-family wiring file that binds neither
> implementation is a redirect with nothing in it.
>
> 63 new tests; the whole BFF suite is 1052.

| Adapter | LOC | Target |
|---|---|---|
| `reply-app-enrichment-firebase.ts` | 128 | `reply_enrichments`. Note it uses `db.getAll()` for batch reads — becomes `WHERE id = ANY($1)`, which is simpler and one round trip. |
| `person-enrichments-dependencies.ts` | 101 | `person_enrichments` — **composite PK**, not the concatenated id |
| `people-projection.ts` | 164 | `people` |
| `call-forwarding-dependencies.ts` | 67 | **no table** — reads Wave 1's `connector_configs` |

#### The ownership question, answered

`call-forwarding-dependencies.ts` was listed above as "(shares `items`; confirm
ownership during the port)". It owns **nothing**. Plan B B3' retired the
per-user call-forwarding config, and the data has lived on the connector-config
primitive at `connector_configs/{uid}/items/telephony` ever since — a store Wave
1 ported. The adapter only reads, and it reads someone else's rows. It gets two
expression indexes in `0002` and no table, and it has nothing to backfill.

Two consequences, and the second is the one to carry into Wave 3:

1. **It could not have shipped before Wave 1 did.** An adapter with no storage
   of its own is not independent of the wave that owns its storage. This is the
   one place the wave ordering above is understated — it was grouped by line
   count rather than by what it reads. Harmless here only because Wave 1 landed
   first; worth checking against `atproto-oauth-store.ts` before Wave 3 starts.
2. **The Firestore version was scoped by luck.** `collectionGroup('items')`
   matches *every* subcollection named `items` in the database — including
   `enrichments/replies/items` and `enrichments/people/items`, both of which this
   same wave ports. Nothing kept them out of the result except the
   `connectorType == 'telephony'` predicate happening to exclude them. `FROM
   connector_configs` is scoped by construction.

#### Three things Wave 2 fixed rather than moved

Wave 1's equivalent section recorded things the plan got wrong. These are
different: they are defects in the *Firestore implementations*, which the port
retires because Postgres has no equivalent limitation. Each is a reason the port
is worth more than a storage swap.

1. **The person-enrichment prefix scan could read another viewer's notes.**
   `listViewerEnrichments` was a `documentId()` range scan from `viewerUid + '_'`,
   and prefix matching cannot tell a separator from a uid character: every
   document owned by a viewer `alice_bob` also matches viewer `alice`'s prefix.
   Firebase uids are alphanumeric, which is the only reason it never fired —
   and `targetUidFromId` already hedged against underscored uids, so the risk
   was recognised at the time. `WHERE viewer_uid = $1` cannot have that bug;
   there is a regression test asserting exactly this pair.

2. **The AI sweep could never see a never-attempted reply.** The port's contract
   says rows never attempted sort *first*. Firestore's `orderBy` excludes
   documents that lack the field, so a reply written before `aiAttemptedAt`
   existed was invisible to the sweep permanently — `enqueueReplyEnrichment`
   seeds the field at creation purely to work around it. `ORDER BY
   ai_attempted_at ASC NULLS FIRST` honours the contract, and the seeding write
   drops to belt-and-braces.

3. **The People projection's two-round-trip write became one.** Firestore has no
   "set only if absent", so protecting `firstReplyAt` meant attempting
   `create()`, catching gRPC ALREADY_EXISTS, re-throwing anything else so a real
   failure was not swallowed, then merge-writing with `FieldValue.increment`.
   `ON CONFLICT DO UPDATE` preserves `first_reply_at` by *not naming it in the
   SET list*, which is the missing primitive, and there is no error path to
   classify.

The one place Firestore's shape survived on purpose: the `null`-means-clear
convention on reply enrichment. Firestore needed a `FieldValue.delete()`
sentinel because a document distinguishes a stored null from an absent key; a
NULL column *is* absence, so the sentinel is gone. What remains is telling
*omitted* from *explicitly null*, which is the same `jsonb`-patch technique
`updateConfig` uses — `JSON.stringify` drops `undefined` and keeps `null`, and
`?` answers the has-it-been-provided question per column.

#### Running it

Same order and same rules as Wave 1, whose release-gate section states them in
full:

```bash
npm run migrate:prod -w @vox-pop/api -- --dry-run
npm run migrate:prod -w @vox-pop/api
npm run backfill:wave2:prod -w @vox-pop/api -- --dry-run
npm run backfill:wave2:prod -w @vox-pop/api
npm run verify:wave2:prod -w @vox-pop/api
```

`verify-wave2.ts` copies `verify-wave1.ts` because the reason that script exists
applies harder here. Wave 1's worry was one quiet field; Wave 2 has two:

- **`reply_enrichments` carries the AI blob** — notes a creator typed,
  transcripts, sentiment. `getEnrichment` logs and returns null on a schema
  mismatch, so a mis-mapped column reads exactly like a reply nobody annotated.
  Nothing 500s. So the check reads *every* row back through the batched path a
  thread view actually calls, and reports any row that comes back with no fields
  set — the shape a botched mapping produces.
- **`person_enrichments` has a key the backfill had to reconstruct.** Splitting
  `{viewer}_{target}` on the first underscore is the exact inverse of
  `personEnrichmentId` only while no uid contains one. A wrong split still
  inserts, still validates, and is simply filed under the wrong pair — invisible
  to the viewer who wrote it. A row count cannot see that, so the check asserts
  the service's read *matches what is stored* rather than merely returning
  something. `getNotes` returns empty defaults for a missing row, so a null check
  here would have passed whether or not the migration worked.

The dry run against production on 2026-08-16 found **32 reply enrichments, 2
person enrichments, 3 people**, no unsplittable ids and no ambiguous ones.

Note the third number against `people-projection.ts`'s header, which says the
projection needs no backfill because it "starts empty and fills correctly from
the first reply". True when written; it has been maintained at write time ever
since and now holds rows, so Wave 2 copies them.

**Wave 3 — auth state.** Self-contained but security-critical; port with the TTL
sweeps in the same change.

| Adapter | LOC | Target |
|---|---|---|
| `refresh-tokens.ts` | 390 | `refresh_tokens`. Rotation + reuse detection is the most delicate logic in the set. Postgres makes it *easier* — reuse detection wants a real transaction — but it needs its own test pass. |
| `atproto-oauth-store.ts` | 327 | the three `atproto_*` tables |

**Wave 4 — identity and orgs.** Last, because everything references `users`, and
because this is where `handles` uniqueness and org membership live. **Ported,
migrated, backfilled and verified 2026-08-17** —
`migrations/0004_wave4_identity_orgs.sql` plus
`0005_wave4_foreign_keys.sql`.

| Adapter | LOC | Target |
|---|---|---|
| `user-profile-read.ts` | 191 | `users`, `handles` |
| `user-identity-write.ts` | 441 | `users`, `handles`, `organizations`. The largest file and the trickiest: handle reservation is a transaction today and stays one, but a `UNIQUE` constraint does most of the work the reservation doc was doing. |
| `organizations-dependencies.ts` | 272 | `organizations`, `organization_members`, `organization_invites`. Already absorbed `onOrgMembershipChanged` (Phase A step 2, done) — so this port also deletes `org-membership-sync.ts`'s Firestore half and the denormalized `orgMemberships` map, replacing the `collectionGroup` rebuild with a `WHERE uid = $1` join. |
| `user-auth.ts` | 168 | § 7 — Firebase Auth, not Firestore. Port last. |

Five things the port found that this table did not predict:

1. **`handles` did not collapse into a `UNIQUE` on `users.handle`**, and the row
   above ("a `UNIQUE` constraint does most of the work the reservation doc was
   doing") is why it was tempting. Two facts in the live data rule it out for
   now: eight of the thirteen users store `handle = ''` as the unonboarded
   marker, which a unique index rejects on the second one; and an *organization*
   can hold a handle, and an org has no `users` row to put the column on. § 5
   already deferred the collapse; these are the specifics.
2. **The `users` row is merged from two sources.** There are 13 `users/`
   documents and 8 Firebase Auth records — but the *phone number* lives on the
   Auth record, on seven of eight, while only four documents carry one. Since
   `phone_number` is what replaces `getUserByPhoneNumber`, copying only Firestore
   would have orphaned five callers, and the symptom would be a stranger getting
   a fresh uid on their next voicemail rather than an error anyone sees.
3. **`revokeUserSessions` was already broken**, and the port fixes it rather than
   moving it. See § 7.
4. **The foreign keys need their own migration.** They can only be added once
   every referenced uid has a row, so `0004` creates the shape, the backfill
   fills it, and `0005` constrains it — which is why `scripts/migrate.ts` grew an
   `--until` flag.
5. **`dev-fixtures.ts` needed a Postgres half of its own.** It writes `users` and
   `handles` directly, so it is the second file Phase 1 was written about; the
   apparently-obvious alternative (compose the bindings' primitives) does not
   work, and that module's header records why.

The shim files (`*-service.ts`, 10–15 lines each) are re-exports and follow
whatever they wrap. Six when this was written; **five are now gone** — Wave 1
took connector-config and screening, Wave 2 took reply-app-enrichment,
person-enrichments and call-forwarding. Each was replaced by a service singleton
in `lib/ports/bindings.ts`, because once a family has two candidate bindings the
wiring has to live where the choice is made.

---

## 7. Auth: almost nothing to do

**The hard part already shipped.** The credential collapse
([`specs/archive/auth-credential-collapse.md`](../archive/auth-credential-collapse.md), complete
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
| `revokeRefreshTokens` | `DELETE FROM refresh_tokens WHERE uid = $1` — we already own this table. **And this was not a port but a fix**: the Firebase call invalidates Firebase ID tokens and session cookies, and this service has issued neither since the credential collapse — so it had been a no-op, and `deactivateUser` was deactivating accounts without ending their sessions. Nothing surfaced it because nothing failed. |
| `setCustomUserClaims` | **Entirely** redundant, not merely largely — deleted rather than ported (2026-08-17). `currentOrg` rides in the session JWT (`session-jwt.ts`), and nothing in the tree ever read a custom claim: the only `customClaims` reads were `setActiveOrgClaims` / `syncOrgClaims`'s own read-modify-write. One of the eight auth records carried claims at all, and their contents were the `orgMemberships` mirror § 5 drops. Its one caller, `POST /users/switch-org`, has therefore never taken effect; the route keeps its contract and carries a note. |

The identity providers are all ours already: atproto OAuth via
`@atproto/oauth-client-node`, phone OTP over Twilio, and dev-login. Nothing to
replace.

**Two prerequisites, both small:**

1. ~~**Bump `jose` 4 → 6** *before* Phase C, on its own.~~ **DONE** — all three
   manifests are on `^6.2.9`.

   The scope estimate (three manifests, four source files) held for the source:
   the only type change was `KeyLike` → `CryptoKey` in `session-jwt.ts`'s
   `SigningKey`, since v6 dropped Node `KeyObject`s from the import path
   entirely. `session-verifier.ts`, `session-policy.ts` and `middleware.ts`
   needed nothing.

   What the estimate missed was **`apps/web/next.config.mjs`** — the PR #858
   WebCrypto pin. v6 collapsed the dual `dist/node` + `dist/browser` layout into
   a single `dist/webapi`, so the alias target vanished and the config's
   deliberate `throw` fired. The pin is *not* obsolete, and this is the part
   worth remembering: it is keyed on the webpack **request**, not the issuer, so
   it was also catching `@atproto/jwk-jose`'s nested `jose@5` — which still ships
   the KeyObject build that 502'd Bluesky login on workerd. Deleting it as
   "obsolete under v6" would have reopened that bug. It now resolves whichever
   WebCrypto entry the installed jose has, and `next.config.test.mts` asserts the
   premise (atproto's jose resolves to `dist/node`) so the guard fails loudly if
   that ever stops being true.

   Verified with a real `NEXT_BUILD_TARGET=cloudflare` build: the server bundle's
   jose is WebCrypto only — `crypto.subtle` present, zero `require("node:crypto")`,
   zero `createPrivateKey`.

2. **The uid is decided, not open: Firebase uids stay the primary key.**

   `users.uid` is `text`, and today's value is the Firebase uid. Every table in
   § 5 keys or foreign-keys off it. It stays that way through Phase C and Phase
   D, and it stays that way after Firebase Auth itself is gone — the uid is by
   then just an opaque string we own, with no live dependency on Google.

   **Do not re-key mid-port, and do not treat "we control identity now" as
   permission to.** Re-keying is a distinct project with a distinct risk profile:
   it rewrites every FK, invalidates every issued session JWT (`sub` is the uid),
   breaks the atproto handoff records and the `enrichments/people` composite ids,
   and has to be coordinated with `apps/mobile`'s local SQLite store. None of
   that is Phase C's problem unless someone makes it Phase C's problem.

   The temptation is real and predictable — porting a schema is exactly when
   "while we're in here" happens, and a Firebase-shaped id in a Postgres table
   we own looks like leftover debt. It is not debt. It is a stable identifier
   whose provenance stopped mattering. If it ever does need to change, do it
   afterwards, behind its own migration, with the session-invalidation plan
   written first.

---

## 8. Blobs: GCS → R2

**R2 was enabled on the account 2026-08-15.** Before that the API refused every
call with `10042: Please enable R2 through the Cloudflare Dashboard`, so nothing
here was actionable. No buckets exist yet.

There are **three** object stores to move, not one, and only the first has the
easy shape. Earlier drafts of this section counted only the signed-URL surface,
which is why the other two went unplanned.

> **Make that four.** The BFF's staged-audio store — the parked bytes of the
> anonymous embed-redirect flow — is a fourth, and this section missed it for the
> same reason it missed avatars: it counted the surface it had a name for. It was
> the cheapest of the lot, because the objects have a **ten-minute TTL**, so
> there was nothing to migrate at all: deploying was the cutover, and the worst
> case was one visitor re-recording. Moved 2026-08-19 to `vox-pop-staged-audio`.
>
> Both BFF stores use R2's **S3 API with SigV4** (`aws4fetch`) rather than a
> Worker binding. A binding is reachable only through the request's `env`, and
> these stores are module-scope singletons in `lib/ports/bindings.ts` — wiring
> one through would put a workerd-shaped seam into every consumer of that file
> and leave the Node entry, the rollback path for the whole soak, with no
> implementation. Worker→R2 over that endpoint stays in-network, so it costs no
> egress.

### 8.1 Antiphony audio blobs — the easy one

Twelve `getSignedUrl` calls, all in Antiphony (Phase E). R2 supports
S3-compatible presigning, so the shape is preserved.

Audio blobs are **content-addressed**, which makes this unusually safe: the CID
is the key, so migration is a copy with the same object names, and correctness is
verifiable by re-hashing rather than by trusting the copy. Cut over by pointing
the signer at R2 once the copy is complete; the fallback is to leave GCS
readable until the CID set is confirmed.

R2's zero egress is the actual prize — audio is the bandwidth in this product,
and it currently leaves Google's network on every play.

### 8.2 The rendition cache — moves with § 9, not with the blobs

`renditions/telephony/{cid}.mp3` in `vox-pop-simple`'s **default** bucket, while
the sources above live in `antiphony-core`'s. Two projects, two migrations. Also
content-addressed, so it inherits 8.1's safety — and it is nearly empty (§ 9:
one object), so it is the one store that is cheaper to **rebuild than to copy**.

Sequencing note stands from § 9: do not move it twice. Whoever owns the
transcoder at the time owns this cache.

### 8.3 Avatars — the one that is not a copy

**Unaccounted for until 2026-08-15.** `POST /users/me/avatar`
([`users-avatar.ts`](../../apps/vox-pop-api/src/adapters/inbound/rest/users-avatar.ts))
writes `avatars/{uid}_{ts}.{ext}` to the default bucket via
`getAdminStorage().bucket()` and returns

```
https://firebasestorage.googleapis.com/v0/b/{bucket}/o/{encoded}?alt=media
```

which the client passes back on `PATCH /users/me`, persisting it into
`users/{uid}.avatarUrl` (`records.ts:133`).

**This is a data migration, not an object copy**, and it is the only store here
with that property. The blobs in 8.1–8.2 are addressed by key, so a copy under
the same name is invisible to everything above it. An avatar is addressed by a
**stored absolute URL whose host is Firebase's media endpoint** — so moving the
bucket means rewriting every `avatarUrl` row, not just copying objects.

Three traps, in the order they will bite:

1. **It fails silently.** `avatarUrl` is `httpsUrl().nullable().optional()`, so a
   row pointing at a dead host still *validates*. Nothing errors; avatars just
   stop rendering. There is no failing read to alert on — check the images.
2. **You cannot rewrite every row.** The column can hold URLs this app did not
   author (`PATCH /users/me` accepts any https URL, and profile imports can
   supply one). A rewrite must filter on *our* bucket host and leave the rest
   alone. `people.ts` and `auth-otp.ts` only project the field; `users-avatar.ts`
   plus the client PATCH is the only path that writes one of ours.
3. **These objects are public, not signed** — unlike everything in 8.1. The R2
   equivalent is a public bucket on a custom domain, which is a different
   configuration from the presigned path, and it is the piece that decides the
   new URL shape. Pick the domain *before* the rewrite, because the rewrite
   bakes it into every row.

The cheap sequencing: stand up the R2 bucket and its custom domain, dual-serve
by leaving GCS readable, rewrite the rows, then stop writing to GCS. Leaving the
old bucket readable indefinitely is a legitimate fallback — avatars are small and
the object count is bounded by user count.

> **Measured 2026-08-19: four objects, one uid.** This subsection was written
> when Firestore was live and a rewrite meant touching two stores; by the time it
> was executed, Postgres was the only reader, so the rewrite is a single
> host-filtered `UPDATE`. The section over-estimated the work — which is the
> right direction for a warning to be wrong in, and the three traps it names all
> still hold. `scripts/migrate-avatars-to-r2.ts` implemented it (deleted
> 2026-10-28 with the bucket it read from; it is in git history), and it
> copied-verified-rewrote **per row**: a row rewritten before its object is
> readable is a broken avatar with no error attached, whereas a row left behind
> after a successful copy is a no-op the next run picks up. Those costs are not
> symmetric.
>
> One thing the section did not anticipate: the route had **no port at all**, so
> the fix was not only a bucket change. `AvatarStore` now owns both halves — the
> write and the public URL — because the URL is persisted, and only the store
> knows where its objects are reachable from.

> **Correction to `lib/ports/bindings.ts`.** Its table calls `StagedAudioStore`
> "the BFF's only Storage use." It is not — this avatar path is a second one,
> and it sits in an inbound REST handler rather than behind a port, which is
> exactly why the audit missed it. Fixed in that file's comment; noted here
> because the same blind spot produced this whole subsection.

---

## 9. The ffmpeg problem

> ✅ **Resolved 2026-08-20 — by moving the problem, not solving it.** The
> transcoder went to **Antiphony**, which owns the audio and already ran the same
> `ffmpeg-static` adapters; it serves renditions from its own audio route as
> `?format=mp3`. `apps/audio-rendition` and its Cloud Run service are deleted, so
> **nothing in this repo needs a runtime that can spawn a subprocess** and the
> "Actions never reaches zero" caveat below no longer holds.
>
> This is the boundary rule in CLAUDE.md applied: a rendition is a fact about the
> audio bytes, so producing it is Antiphony's job. The section is kept for the
> measurement, which is still the best record of how small this workload is.

Workers cannot spawn a subprocess, and both transcode paths do:
`functions/src/services/audioRendition.ts` (webm/opus → mp3) and Antiphony's
`ffmpeg-static` adapters. This is the one requirement Cloudflare's serverless
runtime cannot satisfy at any amount of effort.

`audioRendition` is a *good* candidate for a container despite that, because it
is content-addressed and cached forever: a given CID transcodes once, ever. The
QPS is effectively zero, so a scale-to-zero container costs nothing at rest.

### Measured 2026-08-15 — the workload is smaller than any option assumes

The spec asks for re-measurement before trusting its numbers. Done, against
production:

| Quantity | Measured |
|---|---|
| Source blobs, all time | **13** (`gs://antiphony-core.firebasestorage.app/blobs/`), 1.65 MiB |
| Cached renditions | **1** (`renditions/telephony/`), 155 KiB |
| Total audio in the corpus | **≈1.8 minutes** |
| Clip length | ~0.5 s to ~24 s; median ≈6 s |
| ffmpeg invocations, all time | **1** |

The one rendition is 318,762 bytes of webm/opus in, 159,077 bytes of mp3 out. The
encode is fixed CBR (`-ac 1 -ar 22050 -b:a 64k`), so its duration is recoverable
from its size: **≈20 seconds**. A 20-second speech transcode is sub-second CPU on
any modern core.

> **Note what the 13-vs-1 gap means.** Twelve blobs have never been transcoded.
> The cache is not warm-in-steady-state; it is nearly empty, because almost
> nothing has ever requested a rendition. Both the "QPS is effectively zero"
> claim above and the cold-start worry below were right, but for a stronger
> reason than assumed: this endpoint has served approximately one cache miss in
> its lifetime.

**This should change the decision, not just inform it.** Options 1 and 3 below
are sized for a transcoding service. There is no transcoding service here —
there is a job that has run once, costs a fraction of a CPU-second, and whose
entire back catalogue could be rebuilt from scratch in under a minute.

Options, in the order I would evaluate them:

1. **Cloudflare Containers.** Keeps everything under one vendor and one deploy
   system. Verify cold-start behaviour against the Twilio `<Play>` timeout before
   committing — a caller that gives up mid-cold-start turns a cache miss into a
   failed call.
2. **Keep one small Cloud Run service.** Boring, known to work, and the honest
   fallback. One residual GCP dependency is not a failure state.
3. **ffmpeg.wasm in a Worker.** Attractive on paper; the CPU-time limit and the
   bundle size make it a research task, not a plan.

### Decision (2026-08-15): option 2, and do not build anything

**Move `audioRendition` to a standalone Cloud Run service and delete
`functions/`.** Not a Firebase Function — a plain service, the same shape as the
BFF and telephony, deployed the same way. That distinction is the whole point:
*"keep one small Cloud Run service" and "keep `functions/`" are different
choices*, and only the second one is a failure state. The Firebase-specific
wrapper (`onRequest`, `firebase-functions/logger`) is what gets deleted; the
handler, the SSRF allowlist, and the cache logic port unchanged.

Why this and not the more interesting options, given the numbers above:

- **Cloudflare Containers** means adopting a new runtime and deploy system for a
  job that has run **once**. The cold-start-versus-Twilio-timeout risk the
  original note flags is real and would need testing — spending that on a
  workload of one transcode is the wrong trade. Revisit if volume ever justifies
  it; nothing about this choice forecloses that.
- **ffmpeg.wasm** is a research task, and the thing it would buy — no
  subprocess — is worth little when the subprocess costs a fraction of a
  CPU-second a handful of times a year. It also puts the Twilio path, which
  fails as *static played to a caller*, behind an unproven encoder.
- **Media Transformations cannot do this at all.** Checked 2026-08-15: input
  wants MP4/H.264+AAC (ours is audio-only webm/opus), and `mode=audio` emits
  **M4A**, which is not among the five formats Twilio's `<Play>` accepts (MP3,
  WAV, AIFF, GSM, µ-law). Wrong on both ends, so it is not a fourth option.

#### What "the handler ports unchanged" does NOT cover

Measured 2026-08-15, after the decision above was written. Two of these would
have shipped a service that builds green and fails on its first real request.

**1. `ffmpeg` is not a dependency — it is borrowed from Google's runtime image.**
`functions/src/services/audioRendition.ts:169` (deleted with `functions/` in step
3; read it at `a6e87b3b^` if you need the original) was
`spawn("ffmpeg", …)` off a bare PATH lookup, and `functions/package.json`
declares no `ffmpeg-static`. It resolves today only because the Firebase
Functions Node runtime image happens to ship an ffmpeg binary. **The repo's
`Dockerfile` is `node:22-slim`, which does not.**

So the port needs either `RUN apt-get update && apt-get install -y ffmpeg` in
the new service's Dockerfile, or an `ffmpeg-static` dependency and a `spawn` of
its resolved path. Prefer the apt install: `ffmpeg-static`'s binary is a large
npm artifact, and a container is the one place where the system package manager
is the simpler answer. **Whichever is chosen, the "does it transcode" check has
to run against the built image**, not against a local machine that has ffmpeg on
PATH for unrelated reasons — that is precisely the environment difference that
hides this.

Note this is also the one thing that makes Antiphony's copy of the problem
*easier* than this one: it already declares `ffmpeg-static`, so it has never
depended on the runtime image.

**2. The rendition cache is written through `firebase-admin`.**
`readCachedRendition` / `writeCachedRendition` call
`admin.storage().bucket().file(…)` against `vox-pop-simple`'s default bucket.
That is the *only* thing in the handler that needs Firebase at all.

This is an opportunity, not just a chore: **swapping that pair for an S3 client
against R2 (§ 8.2) drops `firebase-admin` from the service entirely**, leaving a
~200-line container with no Google SDK in it — one whose only remaining tie to
GCP is that it happens to run on Cloud Run. Do it in the same change as the
extraction rather than after; it is two functions, and the alternative is
carrying a Firebase dependency into a service built specifically to shed one.

**3. The SSRF allowlist is coupled to Phase E, asymmetrically.** The source
guard is a hardcoded host set (`ALLOWED_SOURCE_HOSTS = {"storage.googleapis.com"}`)
plus a bucket pin that *is* env-overridable (`ANTIPHONY_BLOB_BUCKET`). So when
Phase E moves Antiphony's blobs to R2, the bucket half can be repointed by
config and **the host half cannot** — every transcode would fail the allowlist
until someone edits code. Read § 9's own explanation of why the bucket pin is
load-bearing before touching either: it is what stops a caller authoring a
source path and poisoning another prompt's cache key.

**Two accelerators worth taking with it**, neither of which needs the decision
above to be right:

1. **Prewarm the cache.** Twelve blobs have no rendition. Transcoding all of them
   once, offline, makes the hit rate 100% for every piece of existing content —
   after which the request-time transcoder only matters for *new* recordings. At
   1.8 minutes of total audio this is a one-minute job.
2. **The strategically right long-term home is Antiphony, at ingest.** It already
   carries `ffmpeg-static` and it owns the blob store, so producing an mp3
   rendition when the blob lands removes the request-time transcoder from this
   repo entirely — both consumers would just read a stored object. That is
   cross-repo (Phase E) and should not block deleting `functions/`, but it is the
   version of this with no transcoder in the serving path at all. It is also
   coupled to the blob-signing ownership question that § 4's Phase E says to
   settle first.

> **Do not let the transcoder decision block the cache.** The rendition cache
> lives in `vox-pop-simple`'s default bucket while the *sources* live in
> `antiphony-core`'s — two projects. § 8's GCS → R2 move touches the cache
> regardless of where ffmpeg ends up, so sequence them together rather than
> moving the cache twice.

Whichever wins, remember `telephonyAudio` is a **live URL Twilio holds**, not a
deprecated alias — the endpoint's deployed name is its contract. Move it by
adding the new origin and re-pointing `TELEPHONY_AUDIO_FUNCTION_URL` and
`AUDIO_RENDITION_FUNCTION_URL`, never by renaming in place.

And note § 2, where this is now **verified rather than suspected**:
`audioRendition` does not serve, so `telephonyaudio` is not the legacy half
of a completed rename — it is the only live endpoint, and both
`AUDIO_RENDITION_FUNCTION_URL` (on the BFF, confirmed on the deployed service)
and `TELEPHONY_AUDIO_FUNCTION_URL` (on telephony) hold the same
`telephonyaudio-…-uc.a.run.app` value. That simplifies the move — **one origin
to cut over, two env vars to repoint** — but it also means the `filename`
support added in #811 has never run in production. Exercise the creator-download
path against the new service explicitly; there is no "it worked before" to fall
back on.

> **Refinement, measured 2026-08-15.** "Never deployed" is right in effect but
> wrong in mechanism, and the mechanism matters when you go to clean up.
> `gcloud functions list` shows **four** functions in `vox-pop-simple`, not one:
>
> | Function | State | Reality |
> |---|---|---|
> | `telephonyAudio` | ACTIVE | The live endpoint. Serves both consumers. |
> | `audioRendition` | UNKNOWN | Function record exists; its Cloud Run service **does not**. Registered, never serving. |
> | `generateSocialVideo` | UNKNOWN | Same — Phase A step 1 deleted the code and the service, leaving the record. |
> | `onOrgMembershipChanged` | **ACTIVE** | **Still running.** Phase A step 2 deleted the code; the deployed function was never removed. |
>
> So `functions/`'s deployed footprint is *larger* than its source tree, not
> smaller. Two records are orphans that make `gcloud functions list` lie, and one
> is a live function whose source no longer exists in the repo.
>
> **`onOrgMembershipChanged` is expected, not a surprise** — #877's commit
> message says it "needs deleting by hand, as `generatesocialvideo` did," and
> that step has not happened. Overlap with the BFF's inline sync is harmless by
> design, since both are idempotent recomputations of the same derived map. The
> one real consequence: the trigger writes *last*, so the latent `viewer`-role
> bug #877 fixed is **still live in production**, because the fixed BFF value
> gets overwritten by the unfixed trigger. Unreachable today (no `viewer`
> memberships exist), but it is not fixed until the function is deleted.

#### Cleanup executed 2026-08-15 — all three deleted, after shipping the BFF first

`gcloud functions list` now returns **`telephonyAudio` and nothing else**, which
finally matches the source tree's one live export. It took a BFF deploy to get
there, and the reason is the useful part of this record.

The two orphan records went first — `audioRendition` and `generateSocialVideo`,
both with no backing Cloud Run service. `telephonyAudio` was re-checked ACTIVE
afterwards: it shares a source file with `audioRendition` but not a service, so
that deletion could not reach it.

**`onOrgMembershipChanged` could not be deleted at that point**, because its
stated pre-condition was false.

The deployed BFF was serving commit `af395e12` from `2026-08-13T23:46Z` —
**eight commits behind master**, and older than #877, which added
`org-membership-sync.ts`. The inline sync did not exist in production, so the
trigger was not redundant overlap: it was the *only* writer of `orgMemberships`
and the org custom claims.

> **A trap worth naming:** the Cloud Run *revision* timestamp says
> `2026-08-14T12:31Z`, twelve hours newer than the code it runs. Revision 00084
> was an env-var change, which mints a revision without rebuilding. **Revision
> age is not code age** — ask `/health`, which reports `COMMIT_SHA`, and compare
> against `git rev-parse origin/master`.

The cause is not a bad deploy but no deploy at all. Every GitHub Actions run
since at least 2026-08-13 has failed in 2–4 seconds with:

> The job was not started because recent account payments have failed or your
> spending limit needs to be increased.

That is account-level and hits **every workflow, CI included**. #877, #878 and
#879 all merged with no CI run and no deploy.

Deleting the trigger at that point would have removed the sole live writer and
left nothing maintaining the derived state — the exact "delete in the wrong
order" gap this section warns about.

##### So the BFF was deployed by hand first

Per [`docs/manual-bff-deploy.md`](../../docs/manual-bff-deploy.md). Because CI
had validated none of the eight unshipped commits, the suite was run locally
first: `typecheck`, `test` (225 files / 2,400 tests), and `lint` all clean.
Deployed with `--update-env-vars` (never `--set-env-vars`; all 17 service env
vars re-counted afterwards), giving revision `vox-pop-api-00085-t2r`, with
`/health` asserted to echo `7fe7112f`.

**Then the sync was shown to work, not just to exist.** "Deployed" was the easy
half; the failure this ordering exists to prevent is a silent one, since
`syncOrgMembership` swallows its errors by design. Three integration risks,
each closed without a production write:

- **Can the BFF's credential set custom claims?** The trigger ran as the
  Functions runtime SA; the BFF authenticates with `ADMIN_SERVICE_ACCOUNT_JSON`.
  Different identity. Closed by `setActiveOrgClaims` — the org-*switch* route in
  `users-actions.ts`, which predates #877 and already calls
  `setCustomUserClaims` in production through that same credential.
- **Is the collection-group index live?** `readMembershipMap` runs
  `collectionGroup('members').where('userId','==',…)`, which needs
  `COLLECTION_GROUP` scope, not just the auto-created `COLLECTION` one. Confirmed
  deployed via `gcloud firestore indexes fields list`. The query is also
  byte-identical to the deleted trigger's, so it was already proven against that
  index.
- **Did the new revision come up clean?** No WARNING-or-above log lines on
  `00085-t2r`; startup probe passed first attempt.

Only then was `onOrgMembershipChanged` deleted, and `telephonyAudio` re-probed
(HTTP 400 `Missing src` — the handler is reached). **The `viewer`-role bug #877
fixed is now actually fixed in production**, which it was not while the trigger
was writing last.

> **This blocks Phases B–D, not just this cleanup.** Every deploy path in the
> sequencing plan below assumes a working Actions runner, and none of them have
> one. Phase B's telephony Worker is "code done, not cut over" for this reason,
> and #879's build-identity stamp — the thing that would let `/health` prove
> what is live — is itself undeployed. Until billing is settled, treat every
> phase as **manual `gcloud run deploy` / `wrangler deploy`**, and treat
> "merged" as explicitly *not* "shipped". The `merged` must mean `shipped`
> guarantee that `deploy-bff.yml`'s own header claims to restore is not in
> force.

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

> **✅ Done 2026-08-19.** `adapters/outbound/fcm/` — the module left
> `outbound/firebase/` because it stopped being a Firebase adapter.
> `lib/google-access-token.ts` mints the bearer with a `jose`-signed RFC 7523
> assertion; `ADMIN_SERVICE_ACCOUNT_JSON` is now FCM's key and nothing else's.
>
> Three details the estimate did not include, each of which is a behaviour
> change rather than a port:
>
> - **v1 has no multicast.** `sendEachForMulticast` was an SDK convenience that
>   fanned out client-side; the batch endpoint behind it is retired. Results are
>   returned positionally so a failure still maps to its token.
> - **The REST field is `fcm_options`, not `fcmOptions`.** The SDK translated.
>   The endpoint ignores the unknown field and returns 200 — so the camelCase
>   spelling breaks notification click-through with no error anywhere.
> - **`INVALID_ARGUMENT` is not a stale-token signal on its own.** FCM returns it
>   for a malformed token *and* a malformed message, and the second fails every
>   token identically. Pruning on it unconditionally would delete every device a
>   user owns, permanently, over one bad payload, on a best-effort path nobody
>   watches. It now prunes only when another token in the same batch succeeded.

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
| **Rate limiting in Postgres.** | § 5 — it goes to Durable Objects or KV, not Neon. A write-per-request against the primary is a self-inflicted outage. **Partly accepted, deliberately, in Phase 4 (2026-08-17)**: a Durable Object is addressable only from inside a Worker, the BFF is on Cloud Run until Phase D, and the clean break that *makes* Phase D possible needs the counter off Firestore first — 4 needs 6, 6 needs 5, 5 needs 4. Postgres breaks the cycle behind a new `RateLimitStore` port, and the DO becomes a third binding at Phase D rather than a rewrite. The objection stands at scale and does not bite at one user / 60 reads per minute; revisit it when the DO is native. |
| **Antiphony coupling.** | Phase E. Settle blob-signing ownership before either side moves. |
| ~~**Stacking on an unfinished cutover.**~~ | **Closed 2026-08-15** — Phase 6 done, App Hosting retired. Replaced by the risk below. |
| **No rollback host for `apps/web`.** Retiring App Hosting removed the standing revert target; a Worker-breaking deploy is an outage, not a revert. | `wrangler rollback` / the Worker version list is the recovery path. Keep `cloudflare-web-build` green in CI — it is now the only pre-merge gate on the sole production build. |
| ~~**`generatesocialvideo` blocks deploys.**~~ | **Closed 2026-08-14/15** — service and function record both deleted. Moot since 2026-08-15 regardless: `gcloud functions list` returns **zero items**, and `deploy-functions.yml` is deleted (§ 9). |
| **Avatars break silently** during the § 8.3 move. `avatarUrl` holds an absolute URL, and a dead host still passes `httpsUrl()` validation — so a bad migration surfaces as missing images, not as an error anyone is paged for. | Dual-serve: leave GCS readable until the rewrite is verified. Check rendered avatars, not read errors. Filter the rewrite on our own bucket host — the column can hold URLs this app did not author. |
| **The ffmpeg container builds green and cannot transcode.** `spawn("ffmpeg")` resolves off PATH today only because Google's Functions image supplies the binary; `node:22-slim` does not (§ 9). | Install ffmpeg in the image, and run the transcode check **against the built image** — a dev machine with ffmpeg on PATH hides exactly this. |
| **Phase E silently breaks the transcoder's SSRF allowlist.** The bucket pin is env-overridable; the *host* set is hardcoded to `storage.googleapis.com`, so moving Antiphony's blobs to R2 fails every transcode until code changes (§ 9). | Change both halves together, and re-read why the bucket pin is load-bearing before relaxing either. |

---

## 12. Rollback

Per-phase, and each is genuinely reversible:

- **A/B (functions, telephony):** the Cloud Run services stay deployed and DNS
  or an env var is the switch, exactly as `apps/web` did it. Restore the URL.
- **C (Neon):** ~~the adapter interface is the seam. A reverted adapter file is a
  reverted migration, provided the dual-write window has not closed.~~
  **Superseded by what Wave 1 actually built** (§ 6). The seam is
  `lib/ports/bindings.ts`, which reads `DATABASE_URL` per call, so rollback is
  **unbinding the secret** — one `gcloud run services update`, no redeploy and
  no revert. There is no dual-write window, by choice.

  The point of no return is therefore not "stop dual-writing" but **the first
  write Postgres accepts that Firestore never saw**. From that moment, unbinding
  is still instant and still correct for reads, but it silently loses whatever
  was written in between. Wave 1's data is small and low-stakes enough that this
  is an acceptable trade; a later wave carrying auth state (Wave 3) should say so
  explicitly rather than inherit the assumption.
- **D (BFF to Worker):** same pattern as `apps/web` — keep Cloud Run warm until
  a full traffic cycle has soaked.

---

## 13. Deploy systems: what retires when

The migration retires deploy *systems*, not just services, and the two do not
retire together — a workflow outlives the thing it deployed by however long the
rollback path stays warm. Recorded here so each phase does not re-decide it.

**Workers Builds already deploys three apps** (`vox-pop-inbox`, `vox-pop-public`,
`vox-pop-embed`), auto-deploying from `master` with no test gate. GitHub Actions
does something different: `ci.yml` is the only thing that runs lint, typecheck,
and every workspace suite. **Neither substitutes for the other**, and this repo
has the evidence in both directions — Workers Builds failed on every commit from
#842 to #851 while CI was green (§ 1e of the cutover runbook), and in August CI
stopped running for days while Workers Builds kept shipping `master`.

> **The failure mode to watch is the asymmetric one: gate down, deployer up.**
> That was the state from ~2026-08-13 until the Actions billing was fixed —
> untested commits auto-deploying to three Workers. A blocked deploy is loud; a
> blocked *gate* is silent, because the deploys keep working.

| Workflow | Fate |
|---|---|
| `ci.yml` | **Permanent.** Nothing on the Cloudflare side replaces it. |
| ~~`deploy-bff.yml`~~ | ✅ **Deleted.** Phase D landed (#912) and the Cloud Run BFF was retired, so the rollback origin it existed to keep warm is gone. `deploy-bff-worker.yml` is the only BFF deployer. |
| `deploy-bff-worker.yml` | **Added 2026-08-19.** wrangler-in-Actions, per the recommendation below. Gates on the BFF suite, asserts the bundle has no `firebase-admin` and stays under a gzip ceiling, then asserts `/health` reports the triggering commit. |
| ~~`deploy-telephony.yml`~~ | ✅ **Deleted 2026-08-19**, with `Dockerfile.telephony` and the Cloud Run service, after the Twilio repoint onto `telephony.voxpop.audio`. |
| ~~`deploy-functions.yml`~~ | **Deleted 2026-08-15** with `functions/` (§ 9, Phase A step 3). **First deploy system retired.** |
| ~~`deploy-rules.yml`~~ | ✅ **Deleted 2026-08-16** with #914, along with `firebase.json`, `.firebaserc`, `firestore.rules`, `firestore.indexes.json` and `storage.rules` — Firestore went, exactly as this row anticipated. |
| `deploy-did-cloudflare.yml` | Keep. Static directory on Pages; nothing to gain by moving it. |
| `deploy-workers.yml` | **Added after this table was written.** Deploys the inbox/public/embed Workers; not part of the migration's retirement plan. |
| `deploy-audio-rendition.yml` | Added 2026-08-15 with § 9's Cloud Run service; **deleted 2026-08-19** with it. It was the reason Actions could never reach zero — the transcoder moved to Antiphony, so that reason is gone. |

**For new Workers, prefer wrangler-in-Actions over Workers Builds** — the BFF at
Phase D especially. Workers Builds settings are dashboard state, not repository
state (§ 1e of the cutover runbook calls this "the one real cost of this
deployment model"), and the BFF carries 17 env vars plus secrets and a `/health`
commit assertion. Keeping that in git beats the dashboard convenience, and only
Actions can gate the deploy on the test run that precedes it.

> **Followed 2026-08-19.** `deploy-bff-worker.yml` is wrangler-in-Actions. The
> count above is now nine vars and twelve secrets — fewer vars than the 17 this
> predicted, because `GCLOUD_PROJECT` and `FIREBASE_PROJECT_ID` went with
> Firebase; more secrets, because the three R2 credentials arrived.
>
> It gained a check this section did not foresee: the bundle is asserted to
> contain no `firebase-admin` and to stay under a gzip ceiling. Phase C's exit is
> an ESLint rule, but a *transitive* dependency can still drag the package in,
> and a Worker that cannot run is a much worse discovery at request time than at
> build time.

The one thing Workers Builds does better: since June 2025 it injects git metadata
(commit SHA, branch) as default build env vars, which would give telephony's
build-identity stamp (#879) without the `--var $(git rev-parse HEAD)` trick and
its "never run bare `wrangler deploy`" footgun. Worth it for telephony, which has
four secrets and no health-assertion machinery; not worth it for the BFF.

**Every job carries a `timeout-minutes`** (added 2026-08-15). The concurrency
group in `ci.yml` cancels runs a newer push made obsolete; it cannot cancel a run
that never finishes, and the default ceiling is 360 minutes. On a private repo
that is six billable hours per wedged run — a live contributor to the August
quota exhaustion, since deploy jobs wait on Cloud Build and CI shells out to a
package registry.

**Staging/production** (planned, not built) should land on Workers environments
plus Neon branches rather than duplicated Actions workflows: a Neon branch is a
copy-on-write clone of production, so it serves staging, preview environments,
and the local dev stack that replaces the Firestore emulator with one mechanism.
Duplicating deploy workflows instead doubles billable minutes and adds a second
secret store per service.

---

## Cross-references

- [`docs/archive/apps-web-cloudflare-cutover.md`](../../docs/archive/apps-web-cloudflare-cutover.md) — the completed `apps/web` move. Phase 6 gates this spec.
- [`specs/archive/cloud-functions.md`](../archive/cloud-functions.md) — what `functions/` held, archived when Phase A step 3 deleted it.
- [`specs/auth-architecture.md`](../auth-architecture.md) — authoritative for the session model § 7 depends on.
- [`specs/data-model.md`](../data-model.md) — the Firestore model § 5 maps from.
- [`specs/data-separation.md`](../data-separation.md) — the three-tier split the enrichment tables preserve.
- [`docs/tech-debt.md`](../../docs/tech-debt.md) — Drift #1 (what is left in `functions/`) and Drift #8 (`apps/web`'s three Admin SDK routes, which Phase C must also clear).
