# Phase 4c — AT Protocol Prompt Publishing (open-core)

> **Status: ✅ Prompt publishing shipped.** Open-core scope (lexicon JSON files, the pure `promptRecordToLexicon` / `profileRecordToLexicon` transforms in [`packages/core/services/atproto-lexicon.ts`](../packages/core/services/atproto-lexicon.ts), the optional `atprotoUri` field on `PromptRecord`, and the `lexicons/` subtree in the public-mirror sync workflow) is all in place. The **apps/web publisher** also shipped — OAuth agent (`apps/web/src/lib/atproto/client.ts`), `repo.uploadBlob`/`repo.putRecord` (`apps/web/src/lib/atproto/publisher.ts`), the `POST /api/v1/atproto/publish-prompt` route, and the opt-in UI checkbox on prompt creation (PR #509; at:// URI persisted back via PR #513). **One deliberate omission:** there is no retry queue — publish is fire-and-forget, and on PDS failure the user gets a non-blocking warning toast.
>
> **Replies are never published (decided 2026-06-18).** Reply records are private and stay in the closed tier — they carry premium AI-enriched fields (see [`data-separation.md`](data-separation.md) § "Replies are NOT published"). The *only* reply-derived data on the public prompt record is an aggregate **`replyCount`** (and optionally `lastReplyAt`). This supersedes the earlier "deferred reply-projection lexicon" framing: there is no public reply lexicon to ship.
>
> **Posture (decided 2026-06-18): projection + opt-in publish, not a true AppView.** The public viewer reads core-api's projection while prompts are *additionally* published to the author's PDS opt-in. A true AppView (firehose ingestion + index + DID resolution + third-party blob serving) is deferred, gated on hosting/renting a PDS — see [`architecture.md`](architecture.md) § "AT Protocol posture".
>
> **Predecessor:** Phase 4a + 4b (the open-source carve-out). See [`decoupling-migration.md`](decoupling-migration.md) § Phase 4.

## Why this is a separate phase

Phase 4a moved the API surface to core-api. Phase 4b is the open-source cut. Phase 4c is the **first capability in core-api that goes beyond apps/web parity** — actually publishing records to a user's PDS.

It's open-core scope because:
- **Lexicons are public protocol definitions.** Hiding them serves nobody; self-hosters need them to interoperate.
- **The publisher is pure server→PDS API.** Nothing about it is hosted-tier-coupled — Twilio, AI enrichment, etc. don't enter.
- **Federation is the long-term play.** Phase 5 (deferred) is full AT Protocol federation; 4c is the first concrete step toward it.

It's NOT a Phase 4a port: there's no apps/web equivalent today. Apps/web has the OAuth handshake plumbing (authorize / callback / client-metadata / disconnect) but no actual publish-to-PDS code path.

## Scope (this phase)

**In:**
1. Lexicon JSON files for `com.voxpop.audio.prompt` and `com.voxpop.actor.profile` under a new top-level `lexicons/` directory.
2. A `packages/core/services/atproto-publisher.ts` interface + implementation: takes an authenticated AT Protocol session and a `PromptRecord`, posts the corresponding lexicon record to the user's PDS, returns the resulting AT URI.
3. A hook in `PromptService.createPrompt` that lets the caller pass a `publishToAtproto?: AtprotoSession` and writes the resulting AT URI back to the prompt record's `atprotoUri` field.

**Out (capture as TODO, defer):**
1. **Reply publishing.** Replies carry AI-enriched fields (`transcription`, `aiSummary`, `sentiment`, `engagementScore`, `aiLabels`, `energyLevel`) populated by the closed-tier `functions/`. Publishing the unredacted Reply leaks paid-tier output for free. Needs a public-projection lexicon (`com.voxpop.audio.reply` minus the AI fields) before it can ship. Specifically:
   - Define `ReplyPublicRecord` in `packages/shared/types/records.ts` — the subset of `ReplyRecord` safe to publish.
   - The publisher converts `ReplyRecord` → `ReplyPublicRecord` before serializing to lexicon shape.
   - Lexicon JSON for `com.voxpop.audio.reply` covers only the public subset.
2. **Federation / Relay ingestion.** Phase 5 territory. Reading other users' PDS records into our AppView is a separate design.
3. **Lexicon validation library.** Lexicon JSON files alone don't validate at runtime. Adding a `@atproto/lexicon` validator pass against outgoing records is good hygiene but not blocking.

## Architecture — where the pieces live

```
lexicons/                                 ← NEW, open-core
  README.md                               ← renamed/moved from specs/lexicons.md (done)
  com/
    voxpop/
      audio/
        prompt.json                       ← canonical lexicon
      actor/
        profile.json                      ← canonical lexicon

packages/shared/
  nsid.ts                                 ← already exists; NSID constants
  types/records.ts                        ← extend PromptRecord with optional `atprotoUri`

packages/core/services/
  atproto-lexicon.ts                      ← NEW: pure record-shape transformation

apps/web/
  src/lib/atproto/
    client.ts                             ← stays (OAuth handshake, origin-bound)
    session-store.ts                      ← NEW: load/save Firestore-backed sessions
    publisher.ts                          ← NEW: holds the OAuth agent, calls
                                            atproto-lexicon to shape the record,
                                            does the actual repo.putRecord
  src/app/(dashboard)/prompts/...         ← UI orchestration: opt-in toggle,
                                            background republish, retry queue
```

The OAuth flow stays in `apps/web` because the redirect URI is registered with the user's PDS during authorize and must address apps/web's origin (see `project_browser_origin_endpoints_stay.md` in session memory for the full classification rule).

**Crucial split:** open-core ships only **pure record transformation** — `PromptRecord` → lexicon-shaped JSON. The actual `repo.putRecord` API call against the PDS stays in apps/web alongside the OAuth client. Reasons:

1. **DPoP-bound tokens can't cross the network.** A DPoP access token is signed against a specific local key pair held by `@atproto/oauth-client-node`. Sending it to core-api over HTTP and asking core-api to use it would require either shipping the private key (no) or proxying every PDS call through apps/web (silly — just publish from apps/web in the first place).
2. **Function-valued session contracts don't survive serialization.** The `@atproto/api` Agent expects refresh callbacks; passing a session over HTTP would force a stateless redesign that adds nothing.
3. **Apps/web is where the trigger UX lives anyway.** The "should I publish? when?" decision needs the full apps/web context (user prefs, current org, prompt visibility, retry queue state).

This means open-core's contribution is small but cleanly defined: lexicon JSON files (the spec) + a TypeScript helper that takes a `PromptRecord` and returns a lexicon-conformant object ready to hand to `Agent.com.atproto.repo.putRecord`. Self-hosters can use the helper directly with their own atproto client; they're not forced through apps/web's session-store shape.

## The transformation contract

`packages/core/services/atproto-lexicon.ts` exports pure functions:

```ts
import { NSID } from '@vox-pop/shared/nsid';
import type { PromptRecord } from '@vox-pop/shared/types/records';

/**
 * Convert a stored PromptRecord into the AT Protocol lexicon shape ready
 * for repo.putRecord. Pure — no I/O, no auth, no SDK dependency. Mirrors
 * the lexicon at `lexicons/com/voxpop/audio/prompt.json`.
 */
export function promptRecordToLexicon(record: PromptRecord): {
    $type: typeof NSID.Prompt;
    title: string;
    description?: string;
    audio: { $type: 'blob'; ref: { $link: string }; mimeType: string; size: number } | null;
    createdAt: string;
    status: 'live' | 'archived';
} {
    // ...pure mapping. Audio blob handling note below.
}

export function profileRecordToLexicon(/* ... */) { /* analogous */ }
```

**Audio blob caveat:** today `PromptRecord.audioUrl` is a Firebase Storage URL; AT Protocol expects a blob CID + size + mimeType. The transformation function returns `audio: null` when the record doesn't yet carry the CID-shaped fields and surfaces the migration as an explicit TODO. Apps/web's publisher will need to upload the raw audio bytes to the PDS via `repo.uploadBlob` first, get a CID back, then pass the augmented record to the transformation. The blob-upload step lives in apps/web (it's I/O to the PDS), not in core.

## The publishing trigger — explicitly NOT scoped here

Whether/when to publish is an apps/web orchestration concern:

- **User toggle**: opt-in per-prompt? Default-on once connected? UI design TBD.
- **Backfill**: republish historical prompts when a user first connects atproto? Probably yes, capped + rate-limited.
- **Failure handling**: publish-to-PDS fails (PDS down, token expired, lexicon validation rejects) — does the create succeed locally with a queued retry, or does it fail loudly? Probably "succeed local, queue retry."

These decisions belong in the implementation PR, after a concrete UX is settled. The 4c plan locks the **shape** so those decisions can land later without a layout change.

## Execution checklist (when 4c lands)

**Open-core PR — landed.** All seven steps shipped:

1. ✅ `lexicons/` directory at repo root with its own MIT `LICENSE`.
2. ✅ `specs/lexicons.md` moved → `lexicons/README.md`; cross-tier reference table marks each row Open/Deferred (Reply = Deferred).
3. ✅ `lexicons/com/voxpop/audio/prompt.json` and `lexicons/com/voxpop/actor/profile.json` authored.
4. ✅ `lexicons` added to the `SUBTREES` env var + bash array + `paths:` filter in both [`.github/workflows/sync-public-core.yml`](../.github/workflows/sync-public-core.yml) and [`scripts/sync-public-core.sh`](../scripts/sync-public-core.sh); runbook prefix listings updated. First-time bootstrap is automatic — workflow falls back to `git subtree add` when public main lacks the prefix.
5. ✅ `atprotoUri?: string` added to `PromptRecord` in [`packages/shared/types/records.ts`](../packages/shared/types/records.ts). Optional field; no migration needed.
6. ✅ [`packages/core/services/atproto-lexicon.ts`](../packages/core/services/atproto-lexicon.ts) exports `promptRecordToLexicon` and `profileRecordToLexicon` (pure, no I/O). 13 vitest cases in the sibling test file.
7. ✅ `PromptService.createPrompt` signature unchanged — publishing stays an apps/web orchestration concern.

**Apps/web PR (lands separately, after 4c open-core PR):**

8. Create `apps/web/src/lib/atproto/publisher.ts` — holds the `@atproto/oauth-client-node` agent, calls `atproto-lexicon.promptRecordToLexicon`, performs `repo.uploadBlob` for the audio + `repo.putRecord` for the lexicon record.
9. Create `apps/web/src/lib/atproto/session-store.ts` — Firestore-backed session load/save. Used by both the OAuth callback (writes) and the publisher (reads).
10. Wire the publishing trigger UX (opt-in toggle on prompt creation, settings-page connect/disconnect, optional backfill). UX design happens here; not blocking the open-core PR.
11. Background-retry queue for failed publishes. Probably a Cloud Functions trigger that watches a `pending_atproto_publishes` collection. Out of scope for the apps/web PR if simpler; can be a follow-up.

**Cross-cutting:**

12. Test plan: emulator-backed integration test against a local AT Protocol PDS instance via `@atproto/dev-env`. The pure-transformation tests in core run without the PDS dep; the apps/web publisher tests stand up the dev-env PDS.

## Why "prompts only, not replies"

Brad scoped this 2026-04-25:

> "We'll want to have AT protocol integrations in the open core for sure, but it's still not clear exactly what shape that takes. Probably just supporting the Prompts and not replies for now."

Concretely, the asymmetry that drives this:

| Record type | AI enrichment | Publishing risk |
| :--- | :--- | :--- |
| Prompt | Optional (rare today) | Low — title/description/audio are user-authored |
| Reply | High (transcription, sentiment, engagement, AI labels) | High — premium hosted-tier output would leak |
| Profile | None | Low — handle/displayName/avatar are public anyway |

So Prompt + Profile are safe to publish faithfully; Reply needs a redaction step that requires its own design pass.

## What this leaves open

- **OAuth-bound capabilities** (authorize, callback, client-metadata.json, disconnect) stay in apps/web. Origin-coupled — the redirect URI is baked into the registered client metadata.
- **DID-as-identity — decided 2026-06-18: DID-native from the start (no migration).** Rather than a future UID→DID migration, **creator accounts become DID-rooted from day one** (created DID-first; phone is an optional linked secondary). Today's Firestore is treated as staging and reset pre-launch, so there is no UID→DID migration to run — the prompt's `authorId` resolves to a DID natively once the reset lands. Until then, the shipped code still keys on Firebase UIDs. See [`architecture.md`](architecture.md) § "Identity — DID-native creators" and [`auth-architecture.md`](auth-architecture.md).
- **Profile publishing.** Easy to ship alongside prompt publishing — the lexicon is even simpler. Worth bundling into the 4c open-core PR (both `promptRecordToLexicon` and `profileRecordToLexicon`) so apps/web can wire whichever trigger UX it wants without a second core PR.
