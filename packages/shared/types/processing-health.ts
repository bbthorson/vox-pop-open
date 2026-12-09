/**
 * Processing health — **re-exported from `@antiphony/shared`** (0.18.0+). What
 * `dev.antiphony.tenant.getProcessingHealth` answers about this tenant's audio
 * processing (per-stage counts, stuck posts, failed posts and why), and the
 * input and output of `dev.antiphony.tenant.redriveProcessing`. Upstream's
 * `specs/processing-health.md` is authoritative. Called by
 * `apps/vox-pop-api/src/lib/processing-health.ts` for the admin console's
 * Processing screen.
 *
 * A Vox Pop module rather than direct imports for the reason `types/blob.ts`
 * gives. **Nothing Vox Pop-specific belongs here**;
 * `types/audio.contract.test.ts` fails when this list stops covering what
 * upstream publishes.
 */
export {
    StageStatusCountsSchema,
    ProcessingStageCountsSchema,
    ProcessingStageErrorViewSchema,
    ProcessingIssueSchema,
    ProcessingIssueListSchema,
    ProcessingHealthSchema,
    RedriveProcessingRequestSchema,
    RedriveProcessingResultSchema,
    type StageStatusCounts,
    type ProcessingStageCounts,
    type ProcessingStageErrorView,
    type ProcessingIssue,
    type ProcessingIssueList,
    type ProcessingHealth,
    type RedriveProcessingRequest,
    type RedriveProcessingResult,
} from '@antiphony/shared/types/processing-health';
