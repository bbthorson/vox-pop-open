/**
 * Deleting posts and their audio — **re-exported from `@antiphony/shared`**
 * (0.10.0+). Antiphony's `specs/deletion.md` is authoritative: a delete is a
 * hard delete plus a content-free ledger row, `replies` decides the fate of the
 * subtree below a deleted post, and every call is idempotent.
 *
 * The BFF's side is `apps/vox-pop-api/src/lib/erasure.ts` (account erasure)
 * and the reply delete route in `adapters/inbound/rest/replies.ts`.
 *
 * A Vox Pop module rather than direct imports for the reason `types/blob.ts`
 * gives: `shared/*` resolves to source through a tsconfig alias, while
 * `@antiphony/shared` resolves to built `dist/`. **Nothing Vox Pop-specific
 * belongs here**; `types/audio.contract.test.ts` fails when this list stops
 * covering what upstream publishes.
 */
export {
    RepliesPolicySchema,
    DeletedPostRefSchema,
    KeptPostRefSchema,
    DeletionPageSchema,
    DeletePostResultSchema,
    DeletePostRequestSchema,
    EraseAuthorResultSchema,
    DeleteSpaceResultSchema,
    type RepliesPolicy,
    type DeletedPostRef,
    type KeptPostRef,
    type DeletionPage,
    type DeletePostResult,
    type DeletePostRequest,
    type EraseAuthorResult,
    type DeleteSpaceResult,
} from '@antiphony/shared/types/deletion';
export { EraseAuthorRequestSchema, type EraseAuthorRequest } from '@antiphony/shared/api-codecs';
