import { apiClient } from '@/lib/api-client';
import type { OnboardingDetailsPatch } from './onboarding-wire';

/**
 * First-run onboarding — the two BFF calls the flow makes.
 *
 * Both routes already exist (`adapters/inbound/rest/users-me.ts`); this feature
 * added nothing to the API. They are the same two apps/web's `useOnboarding`
 * drives, in the same order.
 *
 * Not cached in SQLite, for the same reason `profile.ts` isn't: these are the
 * writes that *create* the account's identity, and there is no sensible offline
 * story for claiming a globally-unique handle.
 */

/**
 * Claim the handle (step 1).
 *
 * Called on every step-1 submit, including the very common case where the value
 * is unchanged from the server-derived one. That is safe by contract rather than
 * by luck: the route documents re-claiming a handle you already hold as a
 * **no-op success**, and only a handle held by someone *else* is a 409. Which
 * means the step needs no "did it change?" branch — and a branch there would be
 * the kind that silently stops claiming after a refactor.
 *
 * A 409 surfaces as an `ApiError` carrying the server's own message.
 */
export async function claimHandle(handle: string): Promise<string> {
    const data = await apiClient.postData<{ handle: string }>('/users/me/handle', { handle });
    return data.handle;
}

/**
 * Save the display name and bio (step 2).
 *
 * The route answers `data: null` — it is a write, not a read — so there is
 * nothing to return and the caller invalidates the profile query instead.
 */
export async function saveOnboardingDetails(patch: OnboardingDetailsPatch): Promise<void> {
    await apiClient.patchData<null>('/users/me', patch);
}
