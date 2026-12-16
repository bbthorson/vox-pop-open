/**
 * atproto spaces — **re-exported from `@antiphony/shared`** (0.9.0+).
 *
 * A space is where Antiphony keeps private records: the triple (authority DID,
 * space type, skey). Vox Pop puts every prompt's replies in one
 * (`audio.voxpop.space.replies/{promptRkey}`, `specs/organizations.md` § 5);
 * the BFF's side is `apps/vox-pop-api/src/lib/reply-space.ts`.
 *
 * A Vox Pop module rather than direct imports for the reason `types/blob.ts`
 * gives: `shared/*` resolves to source through a tsconfig alias, while
 * `@antiphony/shared` resolves to built `dist/`. Named, not `export *`, for the
 * esbuild reason given there too. **Nothing Vox Pop-specific belongs here**:
 * the space type Vox Pop names is `SPACE_NSID` in `nsid.ts`.
 */
export {
    ScopedSpaceKeySchema,
    SpaceAuthorSchema,
    SpaceKeySchema,
    SpacePlacementSchema,
    SpacePolicySchema,
    SpaceRecordSchema,
    SpaceViewSchema,
    type ScopedSpaceKey,
    type SpaceAuthor,
    type SpaceKey,
    type SpacePlacement,
    type SpacePolicy,
    type SpaceRecord,
    type SpaceView,
} from '@antiphony/shared/types/spaces';
export { PutSpaceRequestSchema, type PutSpaceRequest } from '@antiphony/shared/api-codecs';
