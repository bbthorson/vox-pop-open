import type { ReplyView } from 'shared/types/views';

/**
 * The audio URL a reply should play or prefetch: the AI-enhanced master when
 * one exists, else the original upload.
 *
 * Centralized because the choice was previously made independently at four
 * call sites and they disagreed — `ReplyListItem` pre-warmed the HTTP cache
 * with the enhanced URL while `ReplyFeedPanel` played the raw one, so on every
 * reply with enhanced audio the preload fetched bytes playback never read.
 */
export function preferredAudioUrl(
    reply: Pick<ReplyView, 'record' | 'enhancedAudioUrl'>,
): string | undefined {
    return reply.enhancedAudioUrl || reply.record.audioUrl || undefined;
}
