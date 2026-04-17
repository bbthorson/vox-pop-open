import 'server-only';
import { OrganizationService } from '@vox-pop/core/services/organizations';
import { firebaseOrganizationDependencies } from './organizations-dependencies';
import { firebaseCoreServices } from './core-services-firebase';
import { lazySingleton } from './_lazy-singleton';

// Re-export class for back-compat.
export { OrganizationService } from '@vox-pop/core/services/organizations';

/**
 * Firebase-wired `OrganizationService` singleton. Constructed lazily because
 * this module participates in a cycle with `core-services-firebase`; see
 * `_lazy-singleton.ts` for details.
 */
export const organizationService = lazySingleton(
    () => new OrganizationService(firebaseOrganizationDependencies, firebaseCoreServices),
);
