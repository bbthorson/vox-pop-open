import { apiClient } from '../lib/api-client';
import type { ReplyView } from '@vox-pop/shared';

export interface EnrichedReplier {
    handle: string;
    displayName: string;
    avatarUrl: string | null;
    replyCount: number;
    lastReplyDate: string;
}

interface PeopleListResponse {
    people: EnrichedReplier[];
}

interface PersonRepliesResponse {
    replies: ReplyView[];
}

interface PersonNotes {
    notes: string;
    tags: string[];
}

export const peopleService = {
    /** Fetch the list of people who have replied to the user's prompts. */
    async getPeopleList(): Promise<EnrichedReplier[]> {
        const res = await apiClient.get<PeopleListResponse>('/people/list');
        return res.people || [];
    },

    /** Fetch all replies from a specific person. */
    async getPersonReplies(handle: string): Promise<ReplyView[]> {
        const res = await apiClient.get<PersonRepliesResponse>(`/people/${encodeURIComponent(handle)}/replies`);
        return res.replies || [];
    },

    /** Fetch notes and tags for a person. */
    async getPersonNotes(handle: string): Promise<PersonNotes> {
        return apiClient.get<PersonNotes>(`/people/${encodeURIComponent(handle)}/notes`);
    },

    /** Update notes and tags for a person. */
    async updatePersonNotes(handle: string, notes: string, tags: string[]): Promise<void> {
        await apiClient.post(`/people/${encodeURIComponent(handle)}/notes`, { notes, tags });
    },
};
