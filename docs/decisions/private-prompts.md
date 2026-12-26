# Private prompts — decision record

**Status:** API built 2026-12-26. The recipient's page and the create screens are
not built, so nobody can use it from the product yet. Personal prompts only.

## Decision

A creator can address a prompt to **one AT Protocol account**. Only the two of
them can play it or the reply. Holding the link is not enough.

| Question | Rule |
|---|---|
| Does the conversation continue? | One reply per prompt. The recipient can delete it and record another. To go on, either sends a new private prompt. |
| Sent to the wrong person? | The author takes it back at any time, which deletes the prompt and any reply for good. Unopened prompts are deleted after 30 days. |
| Unwanted? | The recipient can block the sender or report the prompt. The sender is not told: to them it looks unopened. |
| Price | Free, 20 a day per author. Vox Pop never contacts the recipient; the author shares the link. |
| Who sees the sender's name? | Anyone with the link, before signing in. Its token is random. Nothing else is shown. |

Phone numbers are a later step. Until then the recipient needs an AT Protocol
account, though not a Vox Pop one.

## How it is enforced

- **Hidden at the lowest layer.** The prompt and its reply live in an
  `audio.voxpop.space.private` space, so the post's own URI says it is private.
  The four post reads in `apps/vox-pop-api/src/lib/antiphony-client.ts` treat such
  a post as missing unless the caller passes `includePrivate`. That covers the
  prompt page, profile, sitemap, OG, oEmbed, embed, exports, MCP, voicemail and
  scoring at once, and any route added later.
  `apps/vox-pop-api/src/lib/private-post-reads.test.ts` lists the only files
  allowed to pass it.
- **A resource of its own**, `/api/v1/private-prompts`, not a third `visibility`.
- **One access rule**, `apps/vox-pop-api/src/lib/private-prompt-access.ts`. The
  author needs a full creator session. The recipient is matched by the DID linked
  to their account, never by handle: a handle is looked up at its source once, at
  creation, so whoever takes over an old handle gets nothing.
- **One 404** for every refusal, the same as for a link that was never made.
- **Private from the first byte.** The space is made before the upload, and a
  failure creates nothing. Antiphony stores identical audio once, where it was
  first uploaded, so a recording that already exists elsewhere is refused.
- **Nothing derived.** No scoring, People entry or public counts. The author can
  turn transcription off, for the prompt and its reply together.

## Known limits

- **Not end-to-end encrypted.** Vox Pop and Antiphony can technically read the
  audio. The recipient's page has to say so.
- A signed audio URL works for up to an hour for anyone it is passed to, as reply
  URLs do.
- A block can't be undone yet.
- A 12-hour reply session counts as the account it belongs to, so someone who
  signed in by SMS to an account with a linked DID can open that account's
  private prompts.
- Local tests run against a stand-in for Antiphony. That an anonymous `getPost`
  and an unsigned audio URL both fail has been read in its source, not yet checked
  live.
