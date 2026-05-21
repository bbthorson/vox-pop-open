import { apiClient } from '../lib/api-client';
import type { ReplyView } from '@vox-pop/shared';

interface SearchRepliesParams {
    q?: string;
    promptId?: string;
    status?: string;
    readStatus?: string;
    dateFrom?: string;
    dateTo?: string;
}

// Search endpoint returns `{ success: true, data: { items, query } }`
// post envelope-Phase-2.
interface SearchRepliesData {
    items: ReplyView[];
    query: string;
}

type BulkAction = 'markRead' | 'archive' | 'delete' | 'restore';

export const replyService = {
    /**
     * Fetch all replies to a single prompt.
     *
     * Replaces the old inbox-fetch-then-filter pattern: the prompt detail
     * screen used to load every reply across every prompt and filter
     * client-side. This goes directly to `/replies?promptId=X` instead.
     *
     * Endpoint returns `{ success: true, data: ReplyView[] }` post
     * envelope-Phase-1a.
     */
    async getRepliesForPrompt(promptId: string, includeArchived = false): Promise<ReplyView[]> {
        const params = new URLSearchParams({ promptId });
        if (includeArchived) params.set('includeArchived', 'true');
        return apiClient.getData<ReplyView[]>(`/replies?${params.toString()}`);
    },

    /** Create a reply to a prompt. Audio must be uploaded first via storageService.
     *  Endpoint returns `{ success: true, data: ReplyView | null }`. */
    async createReply(promptId: string, audioUrl: string): Promise<ReplyView | null> {
        return apiClient.postData<ReplyView | null>('/replies', {
            promptId,
            audioUrl,
        });
    },

    /** Mark a reply as read. */
    async markAsRead(replyId: string): Promise<void> {
        await apiClient.postData<null>(`/replies/${replyId}/read`);
    },

    /** Update reply status (archive, delete, restore). */
    async updateStatus(replyId: string, status: string): Promise<void> {
        await apiClient.patchData<null>(`/replies/${replyId}/status`, { status });
    },

    /** Perform a bulk action on multiple replies. */
    async bulkAction(replyIds: string[], action: BulkAction): Promise<void> {
        await apiClient.postData<null>('/replies/bulk-action', { replyIds, action });
    },

    /** Search replies with filters. */
    async searchReplies(params: SearchRepliesParams): Promise<ReplyView[]> {
        const query = new URLSearchParams();
        if (params.q) query.set('q', params.q);
        if (params.promptId) query.set('promptId', params.promptId);
        if (params.status) query.set('status', params.status);
        if (params.readStatus) query.set('readStatus', params.readStatus);
        if (params.dateFrom) query.set('dateFrom', params.dateFrom);
        if (params.dateTo) query.set('dateTo', params.dateTo);
        const res = await apiClient.getData<SearchRepliesData>(`/replies/search?${query.toString()}`);
        return res.items || [];
    },

    /** Update private notes on a reply. */
    async updateNotes(replyId: string, notes: string): Promise<void> {
        await apiClient.patchData<null>(`/replies/${replyId}/notes`, { notes });
    },
};
