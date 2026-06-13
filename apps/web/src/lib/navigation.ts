import type { ProfileView } from 'shared/types/views';

/**
 * Determines the appropriate redirect path for a user based on their profile status.
 * This function centralizes all redirection logic related to user authentication and onboarding state.
 *
 * @param user - The user's profile data. Can be null or undefined if the user is not logged in.
 * @param options - Optional parameters.
 * @param options.error - An optional error string (e.g., 'invalid_profile') to append to the URL.
 * @returns The path to redirect the user to.
 */
export function getRedirectPath(
  user: ProfileView | null | undefined,
  options: { error?: string | null } = {}
): string {
  const { error } = options;

  // Case 1: There was an error fetching the user's profile. This takes precedence.
  if (error === 'invalid_profile') {
    return '/onboard?error=invalid_profile';
  }

  // Case 2: User is not authenticated.
  if (!user) {
    return '/login';
  }

  // Case 3: User is authenticated and has a handle (is fully onboarded).
  if (user.handle) {
    return '/dashboard';
  }

  // Case 4: User is authenticated but has no handle (needs to onboard).
  return '/onboard';
}
