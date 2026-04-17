import 'server-only';
import { cache } from 'react';
import { FeedService } from '@vox-pop/core/services/feeds';
import { firebaseCoreServices } from './core-services-firebase';

// Re-exports preserve the `@/services/feeds` import path for existing
// consumers — the class and HandleResolution type now live in
// `packages/core/` but callers shouldn't have to care.
export { FeedService } from '@vox-pop/core/services/feeds';
export type { HandleResolution } from '@vox-pop/core/services/feeds';

/**
 * Firebase-wired `FeedService` singleton. The class definition lives in
 * `packages/core/`; this file is the composition boundary that supplies
 * the Firebase-backed `CoreServices` binding and adds RSC-level caching.
 */
export const feedService = new FeedService(firebaseCoreServices);

/**
 * React cache()-wrapped version of getUserProfileData (by handle).
 * Deduplicates Firestore reads within the same RSC render pass
 * (e.g., generateMetadata and the page component both resolve the same handle).
 */
export const getCachedUserProfileData = cache((handle: string) => feedService.getUserProfileData(handle));

/** Cache-wrapped handle resolution for RSC deduplication. */
export const getCachedHandleResolution = cache((handle: string) => feedService.resolveHandle(handle));

/** Cache-wrapped org profile data for RSC deduplication. */
export const getCachedOrgProfileData = cache((slug: string) => feedService.getOrgProfileData(slug));
