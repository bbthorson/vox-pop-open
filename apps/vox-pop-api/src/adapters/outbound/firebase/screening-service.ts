import { ScreeningService } from '@vox-pop/hosted/services/screening';
import { firebaseScreeningDependencies } from './screening-dependencies.js';

/**
 * Firebase-wired `ScreeningService` singleton for the Vox Pop BFF.
 *
 * Per-family wiring module (A3 convention): each migrated route family gets its
 * own small `*-service.ts` here rather than one `core-services-firebase.ts`
 * aggregate. Binds the storage-agnostic `ScreeningService` from `@vox-pop/hosted`
 * to the Firebase binding in this directory.
 */
export const screeningService = new ScreeningService(firebaseScreeningDependencies);
