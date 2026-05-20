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

// `/replies/search` is still on the BARE shape (`{ replies, query }`)
// — Phase 2 of the envelope migration will wrap it. Until then this
// keeps the raw response type so the helper doesn't throw.
interface SearchRepliesResponse {
    replies: ReplyView[];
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

    /** Update reply status (archive, delete, restore).
     *  TODO(envelope-phase-2): `/replies/:id/status` returns BARE
     *  `{ status: 'success' }` — uses raw `.patch` until that endpoint
     *  is migrated. */
    async updateStatus(replyId: string, status: string): Promise<void> {
        await apiClient.patch(`/replies/${replyId}/status`, { status });
    },

    /** Perform a bulk action on multiple replies.
     *  TODO(envelope-phase-2): `/replies/bulk-action` returns BARE
     *  `{ status: 'success', count }`. */
    async bulkAction(replyIds: string[], action: BulkAction): Promise<void> {
        await apiClient.post('/replies/bulk-action', { replyIds, action });
    },

    /** Search replies with filters.
     *  TODO(envelope-phase-2): `/replies/search` returns BARE `{ replies, query }`. */
    async searchReplies(params: SearchRepliesParams): Promise<ReplyView[]> {
        const query = new URLSearchParams();
        if (params.q) query.set('q', params.q);
        if (params.promptId) query.set('promptId', params.promptId);
        if (params.status) query.set('status', params.status);
        if (params.readStatus) query.set('readStatus', params.readStatus);
        if (params.dateFrom) query.set('dateFrom', params.dateFrom);
        if (params.dateTo) query.set('dateTo', params.dateTo);
        const res = await apiClient.get<SearchRepliesResponse>(`/replies/search?${query.toString()}`);
        return res.replies || [];
    },

    /** Update private notes on a reply. */
    async updateNotes(replyId: string, notes: string): Promise<void> {
        await apiClient.patchData<null>(`/replies/${replyId}/notes`, { notes });
    },
};
