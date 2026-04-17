import 'server-only';
import { cache } from 'react';
import { PromptService } from '@vox-pop/core/services/prompts';
import { firebasePromptDependencies } from './prompts-dependencies';
import { firebaseCoreServices } from './core-services-firebase';
import { lazySingleton } from './_lazy-singleton';

// Re-export class + input type for back-compat.
export { PromptService } from '@vox-pop/core/services/prompts';
export type { CreatePromptInput } from '@vox-pop/core/services/prompts';

/**
 * Firebase-wired `PromptService` singleton. Constructed lazily because this
 * module participates in a cycle with `core-services-firebase`; see
 * `_lazy-singleton.ts`.
 */
export const promptService = lazySingleton(
    () => new PromptService(firebasePromptDependencies, firebaseCoreServices),
);

/**
 * React cache()-wrapped version of getPromptData.
 * Deduplicates Firestore reads within the same RSC render pass.
 */
export const getCachedPromptData = cache((promptId: string) => promptService.getPromptData(promptId));
