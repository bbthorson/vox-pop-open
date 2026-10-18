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
