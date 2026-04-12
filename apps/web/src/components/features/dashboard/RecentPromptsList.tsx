import { promptService } from '@/services/prompts';
import { RecentPromptsListClient } from './RecentPromptsListClient';

interface RecentPromptsListProps {
    userId: string;
    selectedPromptId?: string;
}

export async function RecentPromptsList({ userId, selectedPromptId }: RecentPromptsListProps) {
    // Fetch initial data server-side for SEO and fast first paint
    const prompts = await promptService.getPromptsForUser(userId);

    return (
        <RecentPromptsListClient
            userId={userId}
            selectedPromptId={selectedPromptId}
            initialPrompts={prompts}
        />
    );
}
