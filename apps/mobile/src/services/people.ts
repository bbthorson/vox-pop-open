import type { ReplyView } from '@vox-pop/shared';

export interface EnrichedReplier {
    handle: string;
    displayName: string;
    avatarUrl: string | null;
    replyCount: number;
    lastReplyDate: string;
}

interface PersonNotes {
    notes: string;
    tags: string[];
}

/**
 * The People tab is hosted-product UX, not an open-core primitive — `/people/*`
 * was moved off `@vox-pop/core-api`. This shim keeps the existing call sites
 * compiling while the mobile rewrite figures out where this view's data
 * actually comes from (composed client-side from /users + /replies, or
 * fetched from a hosted-product backend).
 */
export const peopleService = {
    /** Stub: returns an empty list until the mobile rewrite picks a data source. */
    async getPeopleList(): Promise<EnrichedReplier[]> {
        return [];
    },

    /** Stub: returns an empty list until the mobile rewrite picks a data source. */
    async getPersonReplies(_handle: string): Promise<ReplyView[]> {
        return [];
    },

    /** Stub: returns empty notes until the mobile rewrite picks a data source. */
    async getPersonNotes(_handle: string): Promise<PersonNotes> {
        return { notes: '', tags: [] };
    },

    /** Stub: no-op until the mobile rewrite picks a data source. */
    async updatePersonNotes(_handle: string, _notes: string, _tags: string[]): Promise<void> {
        // No-op.
    },
};
