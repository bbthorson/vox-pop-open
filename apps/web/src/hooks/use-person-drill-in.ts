'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
    NO_DRILL_IN as NONE,
    PERSON_VIEW_PARAM,
    THEIR_PROMPT_PARAM,
    parsePersonDrillIn,
    type PersonDrillIn,
} from '@/lib/person-drill-in';

export type { PersonDrillIn } from '@/lib/person-drill-in';

/**
 * Where the Relationships tab is inside one person: their profile (no drill),
 * the list of their own prompts, or one of those prompts
 * (`specs/drafts/relationship-prompt-depth.md` § 4.2).
 *
 * Mirrored to two tab-scoped URL params, so every level is a shareable,
 * refreshable address:
 *
 *   ?tab=relationships&person=<id>&view=prompts&theirPromptId=<postId>
 *
 * `theirPromptId`, not `promptId`: the Inbox reads `promptId` as its filter and
 * the Prompts tab as its selection, and all three tabs are mounted at once.
 * `switchTab` (`AppLayout.tsx`) strips both params on a tab change.
 *
 * Each level is its own history entry (`pushState`), so browser Back and the
 * in-app Back both unwind one level at a time, and `popstate` re-reads both
 * params. Same contract as {@link useUrlSyncedSelection}, for two params that
 * have to move together.
 */

function writeUrl(next: PersonDrillIn, mode: 'push' | 'replace') {
    const sp = new URLSearchParams(window.location.search);
    if (next.view) sp.set(PERSON_VIEW_PARAM, next.view);
    else sp.delete(PERSON_VIEW_PARAM);
    if (next.theirPromptId) sp.set(THEIR_PROMPT_PARAM, next.theirPromptId);
    else sp.delete(THEIR_PROMPT_PARAM);
    const qs = sp.toString();
    const url = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
    if (mode === 'push') window.history.pushState(null, '', url);
    else window.history.replaceState(null, '', url);
}

export function usePersonDrillIn(initial: PersonDrillIn = NONE) {
    const [state, setStateRaw] = useState<PersonDrillIn>(initial);
    // The level the handlers decide from. A ref rather than a `setState`
    // updater, because the decision writes history, and updaters must be pure
    // (StrictMode runs them twice, which would push twice).
    const current = useRef(state);
    const setState = useCallback((next: PersonDrillIn) => {
        current.current = next;
        setStateRaw(next);
    }, []);

    const go = useCallback(
        (next: PersonDrillIn) => {
            setState(next);
            writeUrl(next, 'push');
        },
        [setState],
    );

    /** Person → their prompt list. */
    const openList = useCallback(() => go({ view: 'prompts', theirPromptId: null }), [go]);

    /**
     * Open one prompt. From the profile level (the panel's preview rows) the
     * list is pushed first, so Back from the prompt lands on the list, as it
     * would had the user gone through "See all".
     */
    const openPrompt = useCallback(
        (promptId: string) => {
            if (current.current.view !== 'prompts') writeUrl({ view: 'prompts', theirPromptId: null }, 'push');
            go({ view: 'prompts', theirPromptId: promptId });
        },
        [go],
    );

    /** One level up: prompt → list → profile. */
    const back = useCallback(() => {
        go(current.current.theirPromptId ? { view: 'prompts', theirPromptId: null } : NONE);
    }, [go]);

    /**
     * Drop the drill-in from the CURRENT history entry. For a new person
     * selection, which has just pushed its own entry: the previous entry keeps
     * its drill-in for Back, the new one starts at the profile.
     */
    const clearInPlace = useCallback(() => {
        setState(NONE);
        writeUrl(NONE, 'replace');
    }, [setState]);

    /** Null the state without touching the URL: the tab-tap reset, which `switchTab` already cleaned. */
    const resetSilently = useCallback(() => setState(NONE), [setState]);

    useEffect(() => {
        const onPopState = () => setState(parsePersonDrillIn(new URLSearchParams(window.location.search)));
        window.addEventListener('popstate', onPopState);
        return () => window.removeEventListener('popstate', onPopState);
    }, [setState]);

    return { ...state, openList, openPrompt, back, clearInPlace, resetSilently };
}
