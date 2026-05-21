import { apiClient } from '../lib/api-client';
import type { PromptView } from '@vox-pop/shared';

// `GET /prompts` is MULTI-KEY today (`{success, data, nextCursor}` —
// data + nextCursor sibling). Phase 3 of the envelope migration moves
// the cursor INSIDE `data`. Until then, keep the raw `.get` here to
// access the sibling cursor.
interface PromptsResponse {
    success: boolean;
    data: PromptView[];
    nextCursor?: string | null;
}

export const promptService = {
    /** Fetch the authenticated user's prompts. */
    async getMyPrompts(limit = 20, cursor?: string): Promise<PromptView[]> {
        let path = `/prompts?limit=${limit}`;
        if (cursor) path += `&cursor=${cursor}`;
        const res = await apiClient.get<PromptsResponse>(path);
        return res.data || [];
    },

    /** Create a new prompt. Audio must be uploaded first via storageService.
     *  Endpoint returns `{ success: true, data: { promptId } }` post
     *  envelope-Phase-1b. */
    async createPrompt(params: { title: string; description?: string; audioUrl: string }): Promise<{ promptId: string }> {
        return apiClient.postData<{ promptId: string }>('/prompts', {
            title: params.title,
            description: params.description,
            audioUrl: params.audioUrl,
        });
    },

    /** Update prompt status (live, archived). */
    async updateStatus(promptId: string, status: 'live' | 'archived'): Promise<void> {
        await apiClient.patchData<null>(`/prompts/${promptId}/status`, { status });
    },

    /** Delete a prompt permanently. */
    async deletePrompt(promptId: string): Promise<void> {
        await apiClient.deleteData<null>(`/prompts/${promptId}`);
    },
};
