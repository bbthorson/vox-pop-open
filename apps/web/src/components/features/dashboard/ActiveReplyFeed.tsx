import { promptService } from '@/services/prompts';
import { userService } from '@/services/users';
import { replyService } from '@/services/replies';
import { ReplyInteractiveFeed } from './ReplyInteractiveFeed';
import { EmptyState } from '@/components/ui/EmptyState';
import { MessageSquare } from 'lucide-react';

interface ActiveReplyFeedProps {
    promptId: string;
    currentUserId: string;
}

export async function ActiveReplyFeed({ promptId, currentUserId }: ActiveReplyFeedProps) {
    if (!promptId) {
        return (
            <div className="flex h-full items-center justify-center p-8">
                <EmptyState
                    icon={MessageSquare}
                    title="Select a Prompt"
                    description="Choose a prompt from the left panel to view its replies"
                />
            </div>
        );
    }

    const prompt = await promptService.getPromptData(promptId);

    if (!prompt) {
        return (
            <div className="flex h-full items-center justify-center p-8">
                <EmptyState
                    icon={MessageSquare}
                    title="Prompt Not Found"
                    description="The selected prompt could not be loaded."
                />
            </div>
        );
    }

    // Fetch author profile (recipient of replies)
    // For 'archived' check or similar logic inside service
    let authorProfile = null;
    try {
        // Use author.id from the View
        authorProfile = await userService.getUserDataByUid(prompt.author.id);
    } catch (e) {
        console.error("Failed to fetch prompt author profile", e);
    }

    const promptForService = {
        id: prompt.record.id,
        authorId: prompt.author.id,
        status: prompt.record.status
    };

    const replies = await replyService.getRepliesForPrompt(currentUserId, promptForService, authorProfile);

    return (
        <ReplyInteractiveFeed prompt={prompt} replies={replies} />
    );
}
