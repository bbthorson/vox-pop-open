'use client';

import { useCallback, useEffect, useState } from 'react';

/**
 * Shared hook for dashboard tab selection state that mirrors to a URL
 * search param. Replaces the bespoke `selectedXyzId` + `pushState` +
 * `popstate` pattern previously inlined in each of the three tabs
 * (RepliesTab / PerformanceTab / PeopleClient).
 *
 * Behavior:
 * - Local state is the canonical source; URL is mirrored on every change.
 * - Uses `pushState` so browser back/forward navigates through selections
 *   (back from a selected item returns to no-selection, then leaves the
 *   dashboard). This matches the prior per-tab behavior for Replies and
 *   the now-unified behavior for the other two tabs.
 * - Listens for `popstate` so browser back/forward updates local state.
 * - Preserves other URL params (filters, tab) when writing — only the
 *   targeted param is added or removed.
 * - SSR-safe: window touches are guarded; initial state hydrates from
 *   server-passed `initialValue` only.
 *
 * @param paramName - the URL search param to mirror (e.g., `'replyId'`)
 * @param initialValue - the initial selection from server props (or null)
 * @returns `[value, setSelection, resetSilently]` — `resetSilently` nulls the
 *   local selection WITHOUT touching the URL (no `pushState`). Used by the
 *   tab-tap reset path, where `switchTab` has already stripped the param from
 *   the URL via `replaceState`; calling the normal setter there would push a
 *   redundant history entry.
 */
export function useUrlSyncedSelection(
    paramName: string,
    initialValue: string | null,
): [string | null, (next: string | null) => void, () => void] {
    const [value, setValue] = useState<string | null>(initialValue);

    const setSelection = useCallback(
        (next: string | null) => {
            setValue(next);
            if (typeof window === 'undefined') return;
            const sp = new URLSearchParams(window.location.search);
            if (next === null || next === '') {
                sp.delete(paramName);
            } else {
                sp.set(paramName, next);
            }
            const qs = sp.toString();
            // Preserve the URL hash (`#anchor`) — only the search-param slice
            // is owned by this hook.
            const search = qs ? `?${qs}` : '';
            const url = `${window.location.pathname}${search}${window.location.hash}`;
            window.history.pushState(null, '', url);
        },
        [paramName],
    );

    // Null the selection without writing the URL — the caller (tab-tap reset)
    // has already cleaned the param off the URL itself.
    const resetSilently = useCallback(() => setValue(null), []);

    useEffect(() => {
        const onPopState = () => {
            const sp = new URLSearchParams(window.location.search);
            setValue(sp.get(paramName));
        };
        window.addEventListener('popstate', onPopState);
        return () => window.removeEventListener('popstate', onPopState);
    }, [paramName]);

    return [value, setSelection, resetSilently];
}
