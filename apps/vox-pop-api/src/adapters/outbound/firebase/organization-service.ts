import { OrganizationService } from '@vox-pop/hosted';
import { firebaseOrganizationDependencies } from './organizations-dependencies.js';

/**
 * Firebase-wired `OrganizationService` singleton for the Vox Pop BFF.
 *
 * Per-family wiring module (A3 convention): each migrated route family gets its
 * own small `*-service.ts` here rather than one `core-services-firebase.ts`
 * aggregate. Binds the storage-agnostic `OrganizationService` from
 * `@vox-pop/hosted` (which absorbed org/member/invite view hydration on
 * relocation, so it needs only this binding — no CoreServices) to the Firebase
 * binding in this directory.
 */
export const organizationService = new OrganizationService(firebaseOrganizationDependencies);
