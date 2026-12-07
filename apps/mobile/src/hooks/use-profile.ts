import {
    HANDLE_CHECK_DEBOUNCE_MS,
    shouldCheckHandle,
    type HandleAvailability,
} from '@vox-pop/shared/types/settings';
import type { ProfileViewSelf } from '@vox-pop/shared/types/views';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useAuth } from '@/auth/AuthContext';
import { queryKeys } from '@/lib/query-keys';
import * as profile from '@/services/profile';
import type { ProfilePatch } from '@/services/profile-wire';

/**
 * Viewer-profile hooks — the settings screens' read/write path.
 *
 * Unlike `use-inbox.ts` there is no SQLite placeholder here: a profile is not
 * cached locally (see `services/profile.ts`), so the first paint of the settings
 * form is a spinner rather than stale rows. That is the honest trade — editing a
 * profile offline would mean an outbox row and a conflict story for a screen
 * nobody opens on a train.
 */

/** The signed-in viewer's own profile. `null` means signed in but not onboarded. */
export function useProfile() {
    // Same gate as `useInboxFeed`: a cold start would otherwise fire this
    // before the session store restores the user, spending a 401 and both retries.
    const { user } = useAuth();

    return useQuery<ProfileViewSelf | null>({
        queryKey: queryKeys.profile.me(),
        queryFn: () => profile.fetchProfile(),
        enabled: user != null,
    });
}

/**
 * Save the published profile fields.
 *
 * Invalidates the whole `profile` subtree rather than writing the patch into
 * the cache: the server normalizes on write (an empty website becomes null, a
 * handle claim moves the `handles` index), so the response the next read gives
 * is authoritative in a way the submitted values are not.
 */
export function useSaveProfile() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: (patch: ProfilePatch) => profile.saveProfile(patch),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.profile.all });
        },
    });
}

/**
 * Debounced handle availability, mirroring apps/web's effect in
 * `ProfileSettings.tsx` — same `shouldCheckHandle` gate, same
 * `HANDLE_CHECK_DEBOUNCE_MS`, so neither app spends a request the other
 * wouldn't.
 *
 * Deliberately NOT a React Query query. The input is a text field mid-typing:
 * every keystroke would mint a new query key, filling the cache with entries
 * for handles that were never more than a prefix of one.
 */
export function useHandleAvailability(
    candidate: string,
    currentHandle: string | null | undefined,
): HandleAvailability {
    const shouldCheck = shouldCheckHandle(candidate, currentHandle);
    const [result, setResult] = useState<{
        candidate: string;
        status: HandleAvailability;
    } | null>(null);

    useEffect(() => {
        if (!shouldCheck) return;

        // `cancelled` rather than only clearing the timer: the request itself
        // outlives the debounce window, and a late answer for a handle the user
        // has already typed past would overwrite the current one's verdict.
        let cancelled = false;
        const timer = setTimeout(async () => {
            const next = await profile.checkHandleAvailability(candidate);
            if (!cancelled) setResult({ candidate, status: next });
        }, HANDLE_CHECK_DEBOUNCE_MS);

        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [candidate, shouldCheck]);

    if (!shouldCheck) return 'idle';
    return result?.candidate === candidate ? result.status : 'checking';
}
