# Vox Pop API — public contract changelog

Changes to the **public** API contract: the operations in
[`openapi.public.json`](./openapi.public.json), versioned by its `info.version`.
The internal `openapi.json` carries no stability promise and has no changelog.
Package versions (`package.json`) are a separate axis and may differ.

Policy: [`docs/api-versioning.md`](../../docs/api-versioning.md). While the
contract is `0.x`:

- **Breaking** change (an operation or field removed or renamed, a type
  tightened, a new required input) → bump **minor**.
- A **meaning-only** change, where the shape stays the same but a field now
  means something different, counts as **breaking** → **minor**.
- **Additive** change (a new operation, a new optional field) or a
  clarification → bump **patch**.

At `1.0` the contract moves to strict semver. Breaking items are marked
**BREAKING**. The URL major (`/api/v1`) is unchanged by every entry below.

## [0.5.1] — 2026-12-20

Added the optional `blueskyPost` field to public prompt views when the creator has
published the prompt as a Bluesky two-post thread. A patch bump: strictly additive
optional response field.

### Added

- `PromptViewPublic.blueskyPost`: optional object containing `postUri`, `postCid`,
  `replyUri`, `replyCid`, `did`, `postedAt`, and `showReplies`.

## [0.5.0] — 2026-12-20

A user's `handle` is now their atproto identity: the atproto handle (`alice.bsky.social`),
or the DID when the handle never verified, in place of the Vox Pop handle derived from it
at sign-in (`alice`). A minor bump: the shapes are unchanged but the field means
something different, and lookups by the old handle stop working.

### Changed

- **BREAKING (meaning):** `handle` on every profile shape is the atproto handle when one
  is linked, lower-cased, else the DID. An account with no atproto identity keeps its Vox
  Pop handle as a label and has no public page. Public URLs follow it:
  `https://voxpop.audio/@alice.bsky.social`.
- **BREAKING:** `GET /api/v1/users/{handle}` (`getPublicProfile`) takes an atproto
  handle, a DID, or an atproto handle the user used to have. A Vox Pop handle or a uid
  no longer resolves, except the few kept so links already shared keep working.

## [0.4.6] — 2026-12-16

Documented `multipart/form-data` request body schemas on audio upload and inbound webhook
ingestion endpoints, plus optional webhook authentication and idempotency headers. A patch
bump: clarifies existing runtime request contracts with no wire-level behavior change.

### Changed

- `POST /api/v1/audio/upload` (`uploadAudio`): documented `multipart/form-data` request body
  (`file`, optional `parentPostId`).
- `POST /api/v1/ingest/{id}` (`ingestInboundWebhookAudio`): documented `multipart/form-data`
  request body (`file`, optional `promptId`, `text`, `durationSec`) and optional
  `X-VoxPop-Webhook-Token` / `Idempotency-Key` headers.

## [0.4.5] — 2026-12-16

Added explicit upper length bounds on `POST /api/v1/replies` request fields
matching Antiphony's platform limits. A patch bump: documents existing
practical limits (`parentPostId`/`pendingUploadId` ≤ 512, `langs` items ≤ 35,
`selfLabels` ≤ 10 items × 128 chars).

### Changed

- `POST /api/v1/replies` (`createReply`): added `maxLength` / `maxItems` bounds
  on `parentPostId`, `pendingUploadId`, `langs[]`, and `selfLabels`.

## [0.4.4] — 2026-12-16

Aligned public error-code declarations with runtime responses and surfaced the
existing `http://`/`https://` URL scheme constraint in generated JSON Schemas.
A patch bump: additive error-code/envelope fields and schema clarifications only.

### Added

- `ERROR_CODES`: registered `account_deactivated` (403), `reply_to_reply_not_supported`
  (403), and `pending_upload_expired` (404), which handlers and auth middleware
  already emit at runtime.
- `ErrorEnvelope.error`: documented optional `feature` and `requiredTier` fields
  returned on tier-gated 403 responses.

### Changed

- `POST /api/v1/ingest/{id}` (`ingestInboundWebhookAudio`): aligned runtime
  `error.code` values with the declared public error-code enum (`unauthenticated`,
  `account_disabled`, `account_deactivated`, `validation_failed`, `not_found`,
  `conflict`, `unprocessable_entity`, `service_unavailable`).
- `httpsUrl()` fields across public schemas now emit an OpenAPI `pattern`
  matching the existing `http://`/`https://` runtime validation.

## [0.4.3] — 2026-12-15

An organization's prompt now says whose it is. Every member of the organization
hears its replies, so a page that takes a reply should tell the person replying.
A patch bump: one optional field added to a response.

### Added

- `GET /api/v1/prompts/{postId}` (`getPrompt`): `PromptViewPublic.organization`,
  `{ id, name, slug }`, present only when the prompt belongs to an organization.
  Show it before the reply is recorded, e.g. "Your reply goes to Acme's team."

## [0.4.2] — 2026-12-14

Creators can now unlist a personal prompt: it stays off their public profile,
but anyone with its link can still open it and reply. A patch bump: one field
added to a response, and nothing that was already there changes.

### Added

- `GET /api/v1/prompts/{postId}` (`getPrompt`): `PromptViewPublic.visibility`,
  `public` or `unlisted`. An unlisted prompt answers exactly as before; a page
  that renders one should ask search engines not to index it.

## [0.4.1] — 2026-12-06

Promoted audio ingestion to the public API so scripts, PBXs, and external phone
providers can push audio replies into a creator's inbox without going through
Vox Pop's Twilio infrastructure. A patch bump: all three operations are
additive.

### Added

- `POST /api/v1/audio/upload` (`uploadAudio`): now accepts `api`-audience
  access tokens (from `POST /api/v1/auth/token`) so scripts can upload audio
  bytes and receive a content-addressed `BlobRef`.
- `POST /api/v1/replies` (`createReply`): now accepts `api`-audience access
  tokens so scripts can create replies referencing an uploaded `BlobRef`.
- `POST /api/v1/ingest/{id}` (`ingestInboundWebhookAudio`): single-shot
  `multipart/form-data` inbound audio webhook authenticated with a per-webhook
  bearer token (`vpwh_…`, created in Settings → Developers) for phone
  providers, PBXs, and automation tools that post to one static URL. Replies
  are attributed anonymously and rate-limited hourly.

## [0.4.0] — 2026-11-25

`reply.root.uri` and `reply.parent.uri` may now be `at:space/…` URIs, following
the atproto Spaces alpha of 2026-11-24 and `@antiphony/shared@0.16.0`. A minor
bump: a client that validates these against the old `^at://` pattern refuses
the new form.

### Changed

- **BREAKING** `PostRecordPublic.reply.root.uri` / `reply.parent.uri`: the
  pattern is now `^at:(//|space/).+`. A reply in a space names its space parent
  as `at:space/{authority}/{type}/{skey}/{author}/{collection}/{rkey}` (formerly
  `at://{authority}/space/…`). Public URIs keep `at://`.

## [0.3.1] — 2026-11-23

`PostView` embeds now carry optional audio assessment results (`assessment`) and
the `assess` stage status under `processing`, matching `@antiphony/shared@0.15.1`.
A patch: both fields are optional and additive.

### Added

- `PostView`: `embed.assessment` (optional `{ sets, answers, model, createdAt }`
  object when assessment enrichment is ready) and `embed.processing.assess`
  (optional stage state: `pending`, `ready`, `failed`, `skipped`).

## [0.3.0] — 2026-11-06

An export item with `format: 'original'` now downloads like an mp3 item: its
link is a `/api/v1/media/{token}` URL that sends `Content-Disposition`, and its
filename carries the upload's real extension. A minor bump because one of
those links now expires sooner.

### Changed

- **BREAKING** — `exportReplies`: a `format: 'original'` item's `download.url`
  is a five-minute `/api/v1/media/{token}` link, like an `mp3` item's, instead
  of the stored upload's own URL, which was valid for up to an hour. Its
  `download.expiresAt` now gives that five-minute expiry, and is no longer
  `null` for an unsigned upload. Fetch a page before asking for the next, as
  for `mp3` items.
- `streamReplyDownload` serves the original upload for such a link, with the
  upload's own `Content-Type` (usually `audio/webm`) or
  `application/octet-stream` when that type is not a recognised audio type.

### Fixed

- `exportReplies`: a `format: 'original'` item's `download.filename` ended in
  `.mp3` while the bytes were the original upload, usually webm/opus. It now
  ends in the upload's real extension, usually `.webm`.

## [0.2.1] — 2026-10-18

`uploadPendingAudio` now holds a recording only for a prompt that `getPrompt`
returns to a caller with no credential. A patch: every request it now refuses
was already a dead end, because the visitor finishes the reply on the prompt's
page, and that page was already a `404` for each of them.

### Fixed

- `uploadPendingAudio`: `promptId` must be a top-level prompt that is neither
  archived nor hidden by an operator. The id of a reply, or of an archived or
  hidden prompt, is now the same `404` (`not_found`) as an id that does not
  exist, and nothing is held. Before, any existing post id was accepted.
- `uploadPendingAudio`: when the prompt's state cannot be read, the answer is
  the documented `502` (`service_unavailable`), and nothing is held.

## [0.2.0] — 2026-10-17

The two reads the embed widget makes now describe what a caller with no
credential actually receives. 0.1.1 published the shapes our own signed-in
apps read, which listed fields a caller without a credential was never sent
(the asker's email and phone number among them). Fields were removed from
published responses, so this is a minor version. All three embed operations
stay **preview**.

### Changed

- **BREAKING** `getPrompt`: `PromptView` lists only what a caller with no
  credential receives. Removed from the published schema:
  - `views`, `listens` and `engagement`. They are now sent only to the
    person who asked the question; a caller with no credential no longer
    receives `views` or `listens` at all.
  - `viewer`. It is still sent, but it is not part of the contract.
  - Every `author` field other than `id`, `handle`, `displayName`,
    `avatarUrl`, `bio`, `website`, `links` and `bluesky`.
- **BREAKING** `getPrompt`: `authorDid` is now sent only when the asker shows
  their Bluesky account on their profile. Before, it was sent whenever they
  had linked one.
- **BREAKING** `getPrompt`: `kind` is always `prompt` and `status` is always
  `live`. `lastReplyAt` is an ISO 8601 date-time string. The schema used to
  allow other timestamp encodings, which were never sent.
- **BREAKING** `getPrompt`: an error's `message` and `requestId` are always
  Vox Pop's own. Before, some errors passed on another service's text.
- **BREAKING** `getPublicProfile`: the response is `ProfileView`: `id`,
  `handle`, `displayName`, `avatarUrl`, `bio`, `website`, `links` and, when
  the person shows it, `bluesky`. `stats`, `badges`, `isVerified` and
  `createdAt` are no longer in the contract. `stats`, `isVerified` and
  `createdAt` may still be sent, so don't rely on them.
- **BREAKING** `uploadPendingAudio`: a failure to check the prompt is now a
  `502` with `service_unavailable`, not a `404`. A `404` now always means the
  prompt does not exist. Retry the `502`.

## [0.1.1] — 2026-10-17

Additive: three operations, all **preview**. They are the calls the embed
widget makes, published so that the widget's source names nothing this
contract does not cover. None takes a credential. No existing operation
changed, so this is a patch.

### Added

- **`getPrompt`**: `GET /api/v1/prompts/{postId}`. Read one prompt, with a
  playable audio URL when it was recorded.
- **`getPublicProfile`**: `GET /api/v1/users/{handle}`. Read one person's
  public profile by handle.
- **`uploadPendingAudio`**: `POST /api/v1/audio/upload-pending`. Hold a
  recorded reply until the person who recorded it confirms their phone number.

### Changed

- The document's description now says that some operations take no
  credential. Clarification only.

## [0.1.0] — 2026-10-14

The first published contract. Every operation is **preview**: it may change
between minor versions.

### Added

- **`exchangeApiKey`**: `POST /api/v1/auth/token`. Exchange a personal API key
  (created in Settings) for a short-lived access token.
- **`exportReplies`**: `GET /api/v1/exports/replies`. Export the audio of every
  reply to the caller's prompts.
- **`streamReplyDownload`**: `GET /api/v1/media/{token}`. Stream one reply's mp3
  as a named attachment; the link target of an export.
