import { apiClient } from '../lib/api-client';
import type { PromptView } from '@vox-pop/shared';

interface PromptsResponse {
    success: boolean;
    data: PromptView[];
    nextCursor?: string | null;
}

interface CreatePromptResponse {
    success: boolean;
    prompt: { id: string };
}

export const promptService = {
    /** Fetch the authenticated user's prompts. */
    async getMyPrompts(limit = 20, cursor?: string): Promise<PromptView[]> {
        let path = `/prompts?limit=${limit}`;
        if (cursor) path += `&cursor=${cursor}`;
        const res = await apiClient.get<PromptsResponse>(path);
        return res.data || [];
    },

    /** Create a new prompt. Audio must be uploaded first via storageService. */
    async createPrompt(params: { title: string; description?: string; audioUrl: string }): Promise<CreatePromptResponse> {
        return apiClient.post<CreatePromptResponse>('/prompts', {
            title: params.title,
            description: params.description,
            audioUrl: params.audioUrl,
        });
    },

    /** Update prompt status (live, archived). */
    async updateStatus(promptId: string, status: 'live' | 'archived'): Promise<void> {
        await apiClient.patch(`/prompts/${promptId}/status`, { status });
    },

    /** Delete a prompt permanently. */
    async deletePrompt(promptId: string): Promise<void> {
        await apiClient.delete(`/prompts/${promptId}`);
    },
};
