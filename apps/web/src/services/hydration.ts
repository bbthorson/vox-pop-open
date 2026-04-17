import 'server-only';
import { HydrationService } from '@vox-pop/core/services/hydration';
import { firebaseHydrationDependencies } from './hydration-dependencies';

// Re-export class so consumers using `@/services/hydration` keep working;
// the class body itself lives in `packages/core/services/hydration.ts`.
export { HydrationService } from '@vox-pop/core/services/hydration';

/**
 * Firebase-wired `HydrationService` singleton. The class lives in
 * `packages/core/`; this file is the composition boundary that supplies the
 * Firestore-backed dependency binding.
 */
export const hydrationService = new HydrationService(firebaseHydrationDependencies);
