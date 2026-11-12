/**
 * Remote posts — **re-exported from `@antiphony/shared`**. A remote post is an
 * audio post whose record lives on the author's own PDS; the tenant registers
 * it with Antiphony, which fetches and processes the audio and keeps a copy
 * until the source record goes away. Upstream's `types/remote-posts` is
 * authoritative for the shapes and the `dev.antiphony.audio.*` methods that
 * carry them.
 *
 * Nothing in this repo registers one yet: they arrive with org remote posts
 * (`specs/organizations.md` § 5, "Remote posts"). The module exists now so the
 * contract is reachable, and checked, before the first caller is written.
 *
 * A Vox Pop module rather than direct imports for the reason `types/blob.ts`
 * gives: `shared/*` resolves to source through a tsconfig alias, while
 * `@antiphony/shared` resolves to built `dist/`. Named, not `export *`, for the
 * esbuild reason given there too. **Nothing Vox Pop-specific belongs here**;
 * `types/audio.contract.test.ts` fails when this list stops covering what
 * upstream publishes.
 */
export {
    RemotePostUriSchema,
    RemoteSpaceUriSchema,
    RemoteSpaceSchema,
    RemoteBytesFromSchema,
    RegisterRemotePostRequestSchema,
    PatchRemotePostRequestSchema,
    ReprocessRemotePostRequestSchema,
    UnregisterRemotePostRequestSchema,
    RemoteAudioPostRecordSchema,
    RemotePostViewSchema,
    RemoteThreadViewSchema,
    RemoteThreadPageSchema,
    MAX_REMOTE_POSTS_BATCH,
    RemotePostListViewSchema,
    RemotePostsViewSchema,
    DeleteRemotePostResultSchema,
    RecheckRemoteSpaceRequestSchema,
    RecheckRemoteSpaceResultSchema,
    type RemoteSpace,
    type RemoteBytesFrom,
    type RegisterRemotePostRequest,
    type PatchRemotePostRequest,
    type ReprocessRemotePostRequest,
    type UnregisterRemotePostRequest,
    type RemoteAudioPostRecord,
    type RemotePostView,
    type RemoteThreadView,
    type RemoteThreadPage,
    type RemotePostListView,
    type RemotePostsView,
    type DeleteRemotePostResult,
    type RecheckRemoteSpaceRequest,
    type RecheckRemoteSpaceResult,
} from '@antiphony/shared/types/remote-posts';
