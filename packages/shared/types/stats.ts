/**
 * Tenancy stats — **re-exported from `@antiphony/shared`** (0.14.0+). The
 * corpus-level counts `dev.antiphony.tenant.getStats` answers for the calling
 * tenant: counts only, no per-author figure, by upstream's own scope guard.
 * Upstream's `specs/tenancy-stats.md` is authoritative. Called, and cached,
 * by `apps/vox-pop-api/src/lib/tenant-stats.ts` for the admin Overview's
 * volume band.
 *
 * A Vox Pop module rather than direct imports for the reason `types/blob.ts`
 * gives: `shared/*` resolves to source through a tsconfig alias, while
 * `@antiphony/shared` resolves to built `dist/`. Named, not `export *`, for the
 * esbuild reason given there too. **Nothing Vox Pop-specific belongs here**;
 * `types/audio.contract.test.ts` fails when this list stops covering what
 * upstream publishes.
 */
export {
    StatCountsSchema,
    StatWindowsSchema,
    PostStatsSchema,
    TenantStatsSchema,
    type StatCounts,
    type StatWindows,
    type PostStats,
    type TenantStats,
} from '@antiphony/shared/types/stats';
