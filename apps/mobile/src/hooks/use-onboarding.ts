import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { useAuth } from '@/auth/AuthContext';
import { queryKeys } from '@/lib/query-keys';
import * as onboarding from '@/services/onboarding';
import { hasSeenOnboarding, markOnboardingSeen } from '@/services/onboarding-flags';
import { onboardingGateFor, type OnboardingDetailsPatch } from '@/services/onboarding-wire';
import { useProfile } from './use-profile';

/**
 * First-run onboarding hooks — the gate `app/index.tsx` routes on, plus the two
 * writes the flow makes.
 *
 * The decision itself lives in `services/onboarding-wire.ts` and is tested
 * there; what is here is the wiring that feeds it (auth state, the profile
 * query, the device flag) and the honest handling of the states a pure function
 * can't see — "still loading" and "the request failed".
 */

/**
 * Where the entry gate should send a signed-in user.
 *
 * `pending` means *keep showing the splash*. It is a real answer, not a
 * placeholder: redirecting on incomplete information is precisely how a gate
 * flashes the inbox at a user who is about to be pulled into onboarding.
 */
export type OnboardingGateState = 'pending' | 'onboarding' | 'ready';

export function useOnboardingGate(): OnboardingGateState {
    const { user, initializing } = useAuth();
    // `enabled: user != null` inside — a cold start would otherwise spend a 401
    // plus both retries before the session store restores the session.
    const { data: profile, isPending, isError } = useProfile();

    // Synchronous (op-sqlite over JSI), so this resolves within the render that
    // decides the destination. Memoized on the uid rather than cached in state
    // because the flow navigates away itself on completion — nothing here needs
    // to observe the flag changing, only to read it correctly on mount.
    const hasSeenIntro = useMemo(() => (user ? hasSeenOnboarding(user.uid) : false), [user]);

    if (initializing || !user) return 'pending';
    if (isPending) return 'pending';

    // A failed profile read is NOT a reason to onboard. Offline, or a BFF
    // blip, and `profile` is undefined — which `onboardingGateFor` would read
    // as "no handle" and treat as required-onboarding, dropping a fully set-up
    // user into a flow whose first step cannot succeed without the network.
    // The inbox is cache-first and renders offline, so it is the safe landing.
    if (isError) return 'ready';

    return onboardingGateFor(profile ?? null, hasSeenIntro);
}

/** Claim the handle (step 1). Invalidates the profile so the gate re-reads it. */
export function useClaimHandle() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: (handle: string) => onboarding.claimHandle(handle),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.profile.all });
        },
    });
}

/**
 * Save the display name and bio (step 2).
 *
 * Invalidates rather than patching the cache, matching `useSaveProfile`: the
 * server normalizes on write, so the next read is authoritative in a way the
 * submitted values are not.
 */
export function useSaveOnboardingDetails() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: (patch: OnboardingDetailsPatch) => onboarding.saveOnboardingDetails(patch),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.profile.all });
        },
    });
}

/**
 * Mark the flow finished for the signed-in account.
 *
 * Every exit calls this — finish, skip, and the jump into call settings — so
 * that the gate's device-side condition is cleared no matter which door the
 * user leaves by. Never throws (see `onboarding-flags.ts`), which is what makes
 * it safe to call immediately before a `router.replace`.
 */
export function useCompleteOnboarding(): () => void {
    const { user } = useAuth();
    const uid = user?.uid;

    return useCallback(() => {
        if (uid) markOnboardingSeen(uid);
    }, [uid]);
}
