'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * A tab's list-view state (sort, filter, search) mirrored to URL search params.
 *
 * The sibling of {@link useUrlSyncedSelection}, which does the same job for
 * *which item is open*. This one covers *how the list is arranged*, which until
 * now only the Inbox bothered to persist — Prompts and Relationships kept theirs
 * in plain `useState`, so choosing a sort and refreshing silently discarded it
 * and no arrangement could be linked to. Same control, three durabilities, no
 * way for a user to know which one they were looking at.
 *
 * ## Defaults are omitted from the URL
 *
 * A value equal to its default deletes its param rather than writing it. The
 * common landing case therefore has a clean URL, and — more importantly —
 * `?promptSort=lastReply` and no param at all cannot drift apart as two ways of
 * saying the same thing.
 *
 * ## replaceState, not push
 *
 * Unlike selection, which pushes. Arranging a list is a continuous adjustment
 * (especially search, typed a character at a time), and pushing an entry per
 * keystroke buries the previous real view under a dozen steps and turns Back
 * into a slow backspace. The Inbox's search made exactly this call already;
 * this generalizes it. The consequence is that Back does not undo a sort — it
 * leaves the tab — which is the right trade for a control that is one click to
 * put back.
 *
 * ## Reading it back
 *
 * `popstate` re-reads every param, so stepping back onto an entry that carried a
 * different arrangement restores it. Values are run through the caller's own
 * parser (`parse`), which is expected to fall back to the default for anything
 * unrecognized: these are query params, which is to say untrusted input from a
 * link, and an unknown one is a list to render rather than a crash.
 */
export function useUrlSyncedViewState<T extends Record<string, string>>(options: {
    /** Field name → URL param name. Fields not listed here are not mirrored. */
    params: Record<keyof T, string>;
    /** Server-passed starting values, already parsed and validated. */
    initial: T;
    /** Values equal to these are omitted from the URL. */
    defaults: T;
    /** Re-parse the whole state from a `URLSearchParams`, for `popstate`. */
    parse: (searchParams: URLSearchParams) => T;
}): [T, (next: Partial<T>) => void] {
    const { params, initial, defaults, parse } = options;
    const [state, setState] = useState<T>(initial);

    // The callbacks below close over `params`/`defaults`/`parse`, which callers
    // build inline and therefore re-create every render. Holding them in a ref
    // keeps `update` referentially stable, so a panel taking it as a prop does
    // not re-render on every parent paint.
    // Refreshed after each commit rather than during render, which the React
    // Compiler forbids; the ref is only read from event handlers and `popstate`.
    const configRef = useRef({ params, defaults, parse });
    useEffect(() => {
        configRef.current = { params, defaults, parse };
    });

    const update = useCallback((next: Partial<T>) => {
        setState((prev) => {
            const merged = { ...prev, ...next };
            if (typeof window !== 'undefined') {
                const { params: p, defaults: d } = configRef.current;
                const sp = new URLSearchParams(window.location.search);
                for (const field of Object.keys(p) as (keyof T)[]) {
                    const param = p[field];
                    const value = merged[field];
                    if (!value || value === d[field]) sp.delete(param);
                    else sp.set(param, value);
                }
                const qs = sp.toString();
                const search = qs ? `?${qs}` : '';
                // Preserve the hash — only the search-param slice is ours.
                window.history.replaceState(
                    null,
                    '',
                    `${window.location.pathname}${search}${window.location.hash}`,
                );
            }
            return merged;
        });
    }, []);

    useEffect(() => {
        const onPopState = () => {
            setState(configRef.current.parse(new URLSearchParams(window.location.search)));
        };
        window.addEventListener('popstate', onPopState);
        return () => window.removeEventListener('popstate', onPopState);
    }, []);

    return [state, update];
}
