import { apiClient } from '../lib/api-client';
import type { PromptView } from '@vox-pop/shared';

// `GET /prompts` paginated shape post envelope-Phase-3:
// `{ success, data: { items, nextCursor } }`. `apiData<PromptsPage>`
// unwraps the outer envelope; `items` holds the array.
interface PromptsPage {
    items: PromptView[];
    nextCursor?: string | null;
}

export const promptService = {
    /** Fetch the authenticated user's prompts. */
    async getMyPrompts(limit = 20, cursor?: string): Promise<PromptView[]> {
        let path = `/prompts?limit=${limit}`;
        if (cursor) path += `&cursor=${cursor}`;
        const page = await apiClient.getData<PromptsPage>(path);
        return page.items || [];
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
