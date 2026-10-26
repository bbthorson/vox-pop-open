/**
 * The Relationships drill-in's URL state, shared by the server page (first
 * render) and `usePersonDrillIn` (everything after). Plain module, not
 * `'use client'`, so `page.tsx` can call the parser.
 */

export const PERSON_VIEW_PARAM = 'view';
export const THEIR_PROMPT_PARAM = 'theirPromptId';

export interface PersonDrillIn {
    view: 'prompts' | null;
    theirPromptId: string | null;
}

export const NO_DRILL_IN: PersonDrillIn = { view: null, theirPromptId: null };

/** Untrusted URL → state. Anything but `view=prompts` is the profile level. */
export function parsePersonDrillIn(sp: Pick<URLSearchParams, 'get'>): PersonDrillIn {
    if (sp.get(PERSON_VIEW_PARAM) !== 'prompts') return NO_DRILL_IN;
    return { view: 'prompts', theirPromptId: sp.get(THEIR_PROMPT_PARAM) || null };
}
