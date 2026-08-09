/**
 * Re-exported rather than declared: the label precedence moved to
 * `@vox-pop/shared/types/people` when `apps/mobile` grew the same Relationships
 * screen. apps/mobile cannot import from apps/web, and two copies of a product
 * decision is two answers — the same reasoning that moved `REPLY_VIEW_OPTIONS`
 * out of `config/dashboard-controls.ts`.
 *
 * The re-export keeps every existing `@/lib/person-label` import site working.
 * See the shared module for the precedence itself and why the viewer's own
 * label wins.
 */
export { personLabel, personLabelOrEmpty, ANONYMOUS_PERSON_LABEL } from 'shared/types/people';
export type { PersonLabelSource } from 'shared/types/people';
