'use client';

import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { adaptPrompt, adaptPromptPage } from '@vox-pop/bff-client/bff-reads';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import type { PromptView } from 'shared/types/views';
import { TIMING } from '@/config/timing';

/**
 * Reads behind the Relationships drill-in
 * (`specs/drafts/relationship-prompt-depth.md` § 4): a person's own public
 * prompts, through the BFF's public `GET /prompts/by-author/{uid}`.
 *
 * All three are keyed on `profile.id`, never the handle, which can change.
 * Each returns only live prompts the author has not had hidden; the route
 * drops the rest server-side.
 */

const byAuthorPath = (authorUid: string, limit: number, cursor?: string) => {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (cursor) qs.set('cursor', cursor);
    return `/prompts/by-author/${encodeURIComponent(authorUid)}?${qs.toString()}`;
};

/** How many of a person's prompts the Relationships panel previews. */
export const PERSON_PROMPTS_PREVIEW = 3;
const PERSON_PROMPTS_PAGE_SIZE = 20;

/**
 * The preview in `PersonDetailPanel`. Only enabled for a selected person with
 * a handle (`authorUid` null otherwise): a handle-less contact has no public
 * prompts to show.
 */
export function usePersonPromptsPreview(authorUid: string | null) {
    const authenticatedApi = useAuthenticatedApi();
    return useQuery({
        queryKey: ['person-prompts', authorUid],
        queryFn: async (): Promise<PromptView[]> =>
            adaptPromptPage(
                await authenticatedApi.getData<{ items: unknown[]; nextCursor: string | null }>(
                    byAuthorPath(authorUid!, PERSON_PROMPTS_PREVIEW),
                ),
            ).items,
        enabled: !!authorUid,
        staleTime: TIMING.STALE_TIME.PERSON_PROMPTS,
        // A convenience section: a failure hides it, it does not retry at the
        // user. One retry covers a blip.
        retry: 1,
    });
}

/** The drill-in's list level: every live prompt, newest first, cursor-paged. */
export function usePersonPromptsList(authorUid: string | null) {
    const authenticatedApi = useAuthenticatedApi();
    return useInfiniteQuery({
        queryKey: ['person-prompts', authorUid, 'list'],
        queryFn: async ({ pageParam }) =>
            adaptPromptPage(
                await authenticatedApi.getData<{ items: unknown[]; nextCursor: string | null }>(
                    byAuthorPath(authorUid!, PERSON_PROMPTS_PAGE_SIZE, pageParam),
                ),
            ),
        initialPageParam: undefined as string | undefined,
        getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
        enabled: !!authorUid,
        staleTime: TIMING.STALE_TIME.PERSON_PROMPTS,
    });
}

/**
 * The drill-in's detail level. `null` when the prompt does not exist, is not
 * live, or is not this author's: the id comes off the URL, and a hand-edited
 * `theirPromptId` must not render someone else's prompt under this person's
 * name.
 */
export function usePersonPrompt(authorUid: string | null, promptId: string | null) {
    const authenticatedApi = useAuthenticatedApi();
    return useQuery({
        queryKey: ['person-prompt', promptId],
        queryFn: async (): Promise<PromptView | null> =>
            adaptPrompt(await authenticatedApi.getData<unknown>(`/prompts/${encodeURIComponent(promptId!)}`)),
        enabled: !!authorUid && !!promptId,
        staleTime: TIMING.STALE_TIME.PERSON_PROMPTS,
        select: (prompt) =>
            prompt && prompt.record.authorId === authorUid && prompt.record.status === 'live' ? prompt : null,
    });
}
