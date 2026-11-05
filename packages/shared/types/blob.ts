/**
 * AT Protocol blob references — **re-exported from `@antiphony/shared`.**
 *
 * This module used to hand-maintain a copy of Antiphony's `types/blob.ts`, and
 * the copy had already diverged (its `size` was an unbounded `z.number()`
 * against upstream's `z.number().int().min(0)`). Antiphony mints every `BlobRef`
 * this repo ever sees — `POST /api/v1/audio/upload` hashes the bytes to a CID
 * and hands back the object, which clients pass verbatim as the post embed's
 * `audio` — so the shape is upstream's to define and ours to consume.
 *
 * It stays a Vox Pop module rather than the 9 call sites importing
 * `@antiphony/shared/types/blob` directly, for one mechanical reason: every app
 * here resolves `shared/*` through a tsconfig path alias **to source**, while
 * `@antiphony/shared` resolves through node_modules to built `dist/`. Keeping
 * the specifier stable is what let the fork die without a rename storm across
 * the tree. See `specs/archive/antiphony-contract-adoption.md`.
 *
 * **Nothing Vox Pop-specific belongs in here.** An addition would be a new
 * fork; `types/audio.ts` documents the bar a local override has to clear.
 *
 * The named list rather than `export *` was forced under tsup: it kept
 * `@antiphony/shared` external, and esbuild could not resolve a named import
 * through a star re-export it was not allowed to look inside — `records.ts`
 * importing `BlobRefSchema` from here failed the ESM build outright. tsdown's
 * Rolldown resolves it, so the list is now a choice rather than a constraint.
 * What a star
 * would have bought (a schema added upstream arriving without an edit) is
 * bought instead by `types/audio.contract.test.ts`, which fails when this list
 * stops covering everything upstream publishes.
 */
export { BlobRefSchema, type BlobRef } from '@antiphony/shared/types/blob';
