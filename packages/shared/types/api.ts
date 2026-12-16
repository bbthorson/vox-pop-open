import { z } from 'zod';
import { ProfileViewSelfSchema } from './views';

// #region DTOs (Public API Contracts)
// =================================================================================================

/**
 * Actor View — the full view returned to the authenticated user about themselves.
 * Uses ProfileViewSelfSchema which includes private settings but not admin fields.
 */
export const ActorViewSchema = ProfileViewSelfSchema;
export type ActorView = z.infer<typeof ActorViewSchema>;

// #endregion

