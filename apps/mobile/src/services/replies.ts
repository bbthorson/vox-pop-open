import { apiClient } from '../lib/api-client';
import type { ReplyView } from '@vox-pop/shared';

interface InboxResponse {
    replies: ReplyView[];
}

interface CreateReplyResponse {
    success: boolean;
    reply: { id: string };
}

interface SearchRepliesParams {
    q?: string;
    promptId?: string;
    status?: string;
    readStatus?: string;
    dateFrom?: string;
    dateTo?: string;
}

interface SearchRepliesResponse {
    replies: ReplyView[];
}

type BulkAction = 'markRead' | 'archive' | 'delete' | 'restore';

export const replyService = {
    /** Fetch all replies to the authenticated user's prompts (inbox). */
    async getInbox(): Promise<ReplyView[]> {
        const res = await apiClient.get<InboxResponse>('/inbox');
        return res.replies || [];
    },

    /** Create a reply to a prompt. Audio must be uploaded first via storageService. */
    async createReply(promptId: string, audioUrl: string): Promise<CreateReplyResponse> {
        return apiClient.post<CreateReplyResponse>('/replies', {
            promptId,
            audioUrl,
        });
    },

    /** Mark a reply as read. */
    async markAsRead(replyId: string): Promise<void> {
        await apiClient.post(`/replies/${replyId}/read`);
    },

    /** Update reply status (archive, delete, restore). */
    async updateStatus(replyId: string, status: string): Promise<void> {
        await apiClient.patch(`/replies/${replyId}/status`, { status });
    },

    /** Perform a bulk action on multiple replies. */
    async bulkAction(replyIds: string[], action: BulkAction): Promise<void> {
        await apiClient.post('/replies/bulk-action', { replyIds, action });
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
        const res = await apiClient.get<SearchRepliesResponse>(`/replies/search?${query.toString()}`);
        return res.replies || [];
    },

    /** Update private notes on a reply. */
    async updateNotes(replyId: string, notes: string): Promise<void> {
        await apiClient.patch(`/replies/${replyId}/notes`, { notes });
    },
};
