import { PersonEnrichmentsService } from '@vox-pop/hosted/services/person-enrichments';
import { firebasePersonEnrichmentsDependencies } from './person-enrichments-dependencies.js';

/**
 * Firebase-wired `PersonEnrichmentsService` singleton for the Vox Pop BFF.
 *
 * Per-family wiring module (A3 convention): each route family gets its own
 * small `*-service.ts` here rather than one aggregate. Binds the
 * storage-agnostic `PersonEnrichmentsService` from `@vox-pop/hosted` to the
 * Firebase binding in this directory.
 */
export const personEnrichmentsService = new PersonEnrichmentsService(
    firebasePersonEnrichmentsDependencies,
);
