import 'server-only';
import { cache } from 'react';
import { UserService } from '@vox-pop/core/services/users';
import { firebaseUserDependencies } from './users-dependencies';
import { firebaseCoreServices } from './core-services-firebase';
import { lazySingleton } from './_lazy-singleton';

// Re-export class + UpdateProfileDto for back-compat.
export { UserService } from '@vox-pop/core/services/users';
export type { UpdateProfileDto } from '@vox-pop/core/services/users';

/**
 * Firebase-wired `UserService` singleton. Constructed lazily because this
 * module participates in a cycle with `core-services-firebase`; see
 * `_lazy-singleton.ts`.
 */
export const userService = lazySingleton(
    () => new UserService(firebaseUserDependencies, firebaseCoreServices),
);

/**
 * React cache()-wrapped version of getUserDataByUid.
 * Deduplicates Firestore reads within the same RSC render pass
 * (e.g., layout fetches user for auth check, page fetches again for data).
 */
export const getCachedUserByUid = cache((uid: string) => userService.getUserDataByUid(uid));

/**
 * React cache()-wrapped version of getUserData (by handle).
 * Deduplicates Firestore reads within the same RSC render pass
 * (e.g., generateMetadata and the page component both resolve the same handle).
 */
export const getCachedUserData = cache((handle: string) => userService.getUserData(handle));
