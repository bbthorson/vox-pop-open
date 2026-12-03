import type { ReplierForOwner } from 'shared/types/views';

/**
 * Strict MCP PII allowlist and text-budget helpers.
 *
 * `toReplierForOwner` (`lib/contact-pii.ts`) already strips email, internal
 * fields, and `phoneNumber` for any replier with a public handle, but still
 * exposes `phoneNumber` for handle-less (phone-only) callers in the creator's
 * own dashboard. For MCP responses — which are sent to third-party AI clients —
 * we tighten one step further and omit `phoneNumber` and `email` unconditionally.
 */

export interface McpAuthor {
    id: string;
    handle?: string;
    displayName?: string;
    viewerDisplayName?: string;
}

type AuthorLike = Pick<ReplierForOwner, 'id' | 'handle' | 'displayName'>;

/** Project a replier profile to the non-PII MCP author allowlist. */
export function toMcpAuthor(
    author: AuthorLike | undefined,
    fallbackId: string,
    viewerDisplayName?: string,
): McpAuthor {
    const out: McpAuthor = { id: author?.id ?? fallbackId };
    if (author?.handle) out.handle = author.handle;
    if (author?.displayName) out.displayName = author.displayName;
    if (viewerDisplayName) out.viewerDisplayName = viewerDisplayName;
    return out;
}

export const MCP_TRANSCRIPT_SNIPPET_MAX_CHARS = 500;

export interface TruncatedTranscript {
    transcript?: string;
    transcriptTruncated?: boolean;
}

/**
 * Cap transcript length on list/search responses so 20–50 items do not blow up
 * the calling LLM's context window. Full transcripts are returned by `get_reply`.
 */
export function truncateTranscript(
    text: string | undefined,
    maxChars = MCP_TRANSCRIPT_SNIPPET_MAX_CHARS,
): TruncatedTranscript {
    if (!text) return {};
    if (text.length <= maxChars) return { transcript: text };
    return {
        transcript: `${text.slice(0, maxChars).trimEnd()}…`,
        transcriptTruncated: true,
    };
}

/** Canonical dashboard base URL, matching `lib/reply-creation.ts`. */
export function dashboardBaseUrl(): string {
    return (process.env.APP_BASE_URL || 'https://inbox.voxpop.audio').replace(/\/+$/, '');
}

export function promptDashboardUrl(promptId: string): string {
    return `${dashboardBaseUrl()}/prompts/${encodeURIComponent(promptId)}`;
}

export function replyDashboardUrl(replyId: string, promptId?: string): string {
    const base = dashboardBaseUrl();
    if (promptId) {
        return `${base}/prompts/${encodeURIComponent(promptId)}?replyId=${encodeURIComponent(replyId)}`;
    }
    return `${base}/replies?replyId=${encodeURIComponent(replyId)}`;
}
