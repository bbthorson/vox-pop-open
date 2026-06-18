import { PersonEnrichmentsService } from '@vox-pop/hosted/services/person-enrichments';
import { firebasePersonEnrichmentsDependencies } from './person-enrichments-dependencies.js';

/**
 * Firebase-wired service singletons for the relationships service. Mirrors
 * `apps/core-api/src/adapters/outbound/firebase/core-services-firebase.ts` —
 * the storage-agnostic service from `@vox-pop/hosted` bound to its Firebase
 * Admin dependency implementation. Route handlers import from here.
 */
export const personEnrichmentsService = new PersonEnrichmentsService(
    firebasePersonEnrichmentsDependencies,
);
