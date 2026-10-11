# Lexicons

Vox Pop defines no record lexicons of its own. Its posts, replies, audio embeds and
transcripts are Antiphony's `dev.antiphony.*` records, and the standalone
[`bbthorson/antiphony`](https://github.com/bbthorson/antiphony) repo is authoritative for them
(its `lexicons/` directory). `@vox-pop/shared` re-exports the matching Zod contract from
`@antiphony/shared`, pinned exactly.

**Vox Pop's NSID root is `audio.voxpop`**, the reverse of `voxpop.audio`. It names Vox Pop's
atproto space type for prompt replies, `audio.voxpop.space.replies`
([`specs/organizations.md`](../specs/organizations.md) § 5), and anything Vox Pop defines in
future. The earlier `com.voxpop.*` lexicons were retired on 2026-10-11: `com.voxpop` names a
domain Vox Pop doesn't control, and the records they described moved to `dev.antiphony.*`.
The legacy NSID constants still in `packages/shared/nsid.ts` go with the code that reads them.

`LICENSE` (MIT) stays with this directory.
