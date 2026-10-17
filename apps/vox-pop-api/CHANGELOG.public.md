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
