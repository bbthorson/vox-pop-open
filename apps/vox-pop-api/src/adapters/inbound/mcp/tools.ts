import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Context } from 'hono';
import { z } from 'zod';
import { ANONYMOUS_REPLIER_UID } from 'shared/types/records';
import { callAntiphonyJson } from '../../../lib/antiphony-client.js';
import { postIdFromUri, type AntiphonyPostView } from '../../../lib/antiphony-post-view.js';
import { composeRepliesForView, type ComposedReplyView } from '../../../lib/composed-reply-view.js';
import {
    matchesReplyEnrichmentFilters,
    matchesReplyFilters,
    readInboxPage,
    toReplyFilterParams,
} from '../../../lib/reply-feed.js';
import { loadOwnedThreadContext } from '../../../lib/reply-ownership.js';
import { resolveReplyDownload } from '../../../lib/reply-download.js';
import {
    getPromptAppStates,
    listPeople,
    loadUserProfiles,
    personEnrichmentsService,
} from '../../../lib/ports/bindings.js';
import {
    promptDashboardUrl,
    replyDashboardUrl,
    toMcpAuthor,
    truncateTranscript,
    type McpAuthor,
} from './pii.js';

/**
 * Read-only V1 MCP tools for Vox Pop (`specs/drafts/mcp-server.md`).
 *
 * Every tool is strictly viewer-scoped to the resolved creator `viewerUid`
 * (from `ctx.props.did` → `findUserByDid`) and projects all replier identities
 * through `toMcpAuthor` so listener phone numbers and emails never leave Vox Pop.
 */

export const MCP_SEARCH_SCAN_LIMIT = 100;

export interface McpToolContext {
    c: Context;
    viewerUid: string;
    did: string;
}

export interface McpPromptItem {
    postId: string;
    title?: string;
    text?: string;
    createdAt: string;
    status: 'live' | 'archived';
    replyCount: number;
    lastReplyAt?: string;
    transcript?: string;
    dashboardUrl: string;
}

export interface McpReplySummaryItem {
    replyId: string;
    promptId?: string;
    createdAt: string;
    durationSec?: number;
    isRead: boolean;
    status: 'live' | 'archived';
    author: McpAuthor;
    transcript?: string;
    transcriptTruncated?: boolean;
    sentiment?: 'Positive' | 'Negative' | 'Neutral';
    energyLevel?: 'High' | 'Low' | 'Neutral';
    engagementScore?: number;
    notes?: string;
    dashboardUrl: string;
}

export interface McpReplyDetailItem extends Omit<McpReplySummaryItem, 'transcriptTruncated'> {
    aiStatus?: ComposedReplyView['aiStatus'];
    playbackUrl?: string;
    playbackExpiresAt?: string | null;
}

function isoString(value: string | Date | undefined): string | undefined {
    if (!value) return undefined;
    return value instanceof Date ? value.toISOString() : String(value);
}

function formatReplySummary(
    r: ComposedReplyView,
    viewerLabels: Record<string, string>,
): McpReplySummaryItem {
    const replyId = postIdFromUri(r.uri);
    const rootUri = r.record.reply?.root?.uri;
    const promptId = rootUri ? postIdFromUri(rootUri) : undefined;
    const durationMs = r.embed?.durationMs;
    const { transcript, transcriptTruncated } = truncateTranscript(r.transcription);

    const item: McpReplySummaryItem = {
        replyId,
        ...(promptId ? { promptId } : {}),
        createdAt: isoString(r.record.createdAt) ?? new Date(0).toISOString(),
        ...(durationMs !== undefined ? { durationSec: Math.round(durationMs / 1000) } : {}),
        isRead: r.isRead,
        status: r.status,
        author: toMcpAuthor(r.author, r.authorId, viewerLabels[r.authorId]),
        ...(transcript !== undefined ? { transcript } : {}),
        ...(transcriptTruncated ? { transcriptTruncated } : {}),
        ...(r.sentiment ? { sentiment: r.sentiment } : {}),
        ...(r.energyLevel ? { energyLevel: r.energyLevel } : {}),
        ...(r.engagementScore !== undefined ? { engagementScore: r.engagementScore } : {}),
        ...(r.notes ? { notes: r.notes } : {}),
        dashboardUrl: replyDashboardUrl(replyId, promptId),
    };
    return item;
}

function jsonToolResult(data: unknown) {
    return {
        content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
    };
}

function errorToolResult(message: string) {
    return {
        isError: true,
        content: [{ type: 'text' as const, text: message }],
    };
}

// ---------------------------------------------------------------------------
// Tool implementations (exported individually for direct unit testing)
// ---------------------------------------------------------------------------

export async function handleListPrompts(
    ctx: McpToolContext,
    input: { status?: 'live' | 'archived' | 'all'; limit?: number; cursor?: string },
) {
    const statusFilter = input.status ?? 'all';
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 50);

    const qs = new URLSearchParams({ kind: 'prompt', limit: String(limit) });
    if (input.cursor) qs.set('cursor', input.cursor);

    const result = await callAntiphonyJson<{ items: AntiphonyPostView[]; nextCursor: string | null }>(
        ctx.c,
        'GET',
        `/api/v1/posts?${qs.toString()}`,
        { actingActor: ctx.viewerUid },
    );
    if (!result.ok || !result.data) {
        return errorToolResult('Failed to load prompts from upstream.');
    }

    const postIds = result.data.items.map((p) => postIdFromUri(p.uri));
    const appStates = await getPromptAppStates(postIds);

    const items: McpPromptItem[] = [];
    for (const post of result.data.items) {
        const postId = postIdFromUri(post.uri);
        const state = appStates.get(postId);
        const status: 'live' | 'archived' = state?.status === 'archived' ? 'archived' : 'live';
        if (statusFilter !== 'all' && status !== statusFilter) continue;

        items.push({
            postId,
            ...(post.record.title ? { title: post.record.title } : {}),
            ...(post.record.text ? { text: post.record.text } : {}),
            createdAt: isoString(post.record.createdAt) ?? new Date(0).toISOString(),
            status,
            replyCount: state?.replyCount ?? 0,
            ...(state?.lastReplyAt ? { lastReplyAt: isoString(state.lastReplyAt) } : {}),
            ...(post.embed?.transcript?.text ? { transcript: post.embed.transcript.text } : {}),
            dashboardUrl: promptDashboardUrl(postId),
        });
    }

    return jsonToolResult({ items, nextCursor: result.data.nextCursor });
}

export async function handleSearchReplies(
    ctx: McpToolContext,
    input: {
        promptId?: string;
        query?: string;
        status?: 'live' | 'archived' | 'all';
        readStatus?: 'all' | 'read' | 'unread';
        dateFrom?: string;
        dateTo?: string;
        sentiment?: 'Positive' | 'Negative' | 'Neutral';
        energyLevel?: 'High' | 'Low' | 'Neutral';
        minEngagementScore?: number;
        limit?: number;
        cursor?: string;
    },
) {
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 50);
    const filters = toReplyFilterParams({
        promptId: input.promptId,
        status: input.status ?? 'live',
        readStatus: input.readStatus ?? 'all',
        dateFrom: input.dateFrom,
        dateTo: input.dateTo,
    });
    const enrichmentFilters = {
        sentiment: input.sentiment,
        energyLevel: input.energyLevel,
        minEngagementScore: input.minEngagementScore,
    };
    const hasEnrichmentFilter =
        input.sentiment !== undefined ||
        input.energyLevel !== undefined ||
        input.minEngagementScore !== undefined;
    const trimmedQuery = input.query?.trim();

    const viewerLabels = await personEnrichmentsService.getDisplayNames(ctx.viewerUid);

    // Browse mode: no transcript text query and no Clef score filter → use cursor-paged inbox feed.
    if (!trimmedQuery && !hasEnrichmentFilter) {
        const page = await readInboxPage(ctx.c, ctx.viewerUid, {
            limit,
            cursor: input.cursor,
            filters,
        });
        if (!page.ok) {
            return errorToolResult('Failed to load replies.');
        }
        return jsonToolResult({
            items: page.items.map((r) => formatReplySummary(r, viewerLabels)),
            nextCursor: page.nextCursor,
        });
    }

    // Bounded scan mode: fetch most recent MCP_SEARCH_SCAN_LIMIT replies and filter in-process.
    const qs = new URLSearchParams({
        rootAuthor: ctx.viewerUid,
        limit: String(MCP_SEARCH_SCAN_LIMIT),
    });
    const result = await callAntiphonyJson<{ items: AntiphonyPostView[]; nextCursor: string | null }>(
        ctx.c,
        'GET',
        `/api/v1/posts?${qs.toString()}`,
        { actingActor: ctx.viewerUid },
    );
    if (!result.ok || !result.data) {
        return errorToolResult('Failed to search replies.');
    }

    const composed = await composeRepliesForView(result.data.items, { isRootAuthor: true });
    const needle = trimmedQuery?.toLowerCase();

    const matched = composed.filter((r) => {
        if (!matchesReplyFilters(r, filters)) return false;
        if (!matchesReplyEnrichmentFilters(r, enrichmentFilters)) return false;
        if (needle && !r.transcription?.toLowerCase().includes(needle)) return false;
        return true;
    });

    const items = matched.slice(0, limit).map((r) => formatReplySummary(r, viewerLabels));
    const scanNote =
        result.data.nextCursor !== null
            ? `Searched the ${result.data.items.length} most recent replies; older replies were not scanned.`
            : undefined;

    return jsonToolResult({
        items,
        nextCursor: null,
        ...(scanNote ? { scanNote } : {}),
    });
}

export async function handleGetReply(ctx: McpToolContext, input: { replyId: string }) {
    const owned = await loadOwnedThreadContext(ctx.c, input.replyId, ctx.viewerUid);
    if (!owned.ok) {
        return errorToolResult(
            owned.status === 404 || owned.status === 403
                ? 'Reply not found or not owned by you.'
                : 'Failed to load reply.',
        );
    }

    const [[composed], viewerLabels] = await Promise.all([
        composeRepliesForView([owned.target], { isRootAuthor: true }),
        personEnrichmentsService.getDisplayNames(ctx.viewerUid),
    ]);
    if (!composed) {
        return errorToolResult('Reply not found.');
    }

    const replyId = postIdFromUri(composed.uri);
    const promptId = postIdFromUri(owned.root.uri);
    const durationMs = composed.embed?.durationMs;

    let playbackUrl: string | undefined;
    let playbackExpiresAt: string | null | undefined;
    if (owned.target.embed?.url) {
        try {
            const download = await resolveReplyDownload(ctx.c, {
                postId: replyId,
                uid: ctx.viewerUid,
                sourceUrl: owned.target.embed.url,
                filename: `${replyId}.mp3`,
            });
            playbackUrl = download.url;
            playbackExpiresAt = download.expiresAt;
        } catch {
            // Playback URL is best-effort; transcript and metadata still return cleanly.
        }
    }

    const detail: McpReplyDetailItem = {
        replyId,
        promptId,
        createdAt: isoString(composed.record.createdAt) ?? new Date(0).toISOString(),
        ...(durationMs !== undefined ? { durationSec: Math.round(durationMs / 1000) } : {}),
        isRead: composed.isRead,
        status: composed.status,
        author: toMcpAuthor(composed.author, composed.authorId, viewerLabels[composed.authorId]),
        ...(composed.transcription !== undefined ? { transcript: composed.transcription } : {}),
        ...(composed.sentiment ? { sentiment: composed.sentiment } : {}),
        ...(composed.energyLevel ? { energyLevel: composed.energyLevel } : {}),
        ...(composed.engagementScore !== undefined ? { engagementScore: composed.engagementScore } : {}),
        ...(composed.aiStatus ? { aiStatus: composed.aiStatus } : {}),
        ...(composed.notes ? { notes: composed.notes } : {}),
        dashboardUrl: replyDashboardUrl(replyId, promptId),
        ...(playbackUrl ? { playbackUrl, playbackExpiresAt: playbackExpiresAt ?? null } : {}),
    };

    return jsonToolResult(detail);
}

export async function handleGetPersonHistory(
    ctx: McpToolContext,
    input: { personId?: string; handle?: string; limit?: number },
) {
    if (!input.personId && !input.handle) {
        return errorToolResult('Provide either personId or handle.');
    }
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 50);

    const rollups = await listPeople(ctx.viewerUid);
    if (rollups.length === 0) {
        return errorToolResult('Person not found in your audience.');
    }

    const [profiles, viewerLabels] = await Promise.all([
        loadUserProfiles(rollups.map((r) => r.personUid)),
        personEnrichmentsService.getDisplayNames(ctx.viewerUid),
    ]);

    const normalizedHandle = input.handle?.replace(/^@/, '').toLowerCase();
    const rollup = rollups.find((r) => {
        if (input.personId && r.personUid === input.personId) return true;
        if (normalizedHandle) {
            const profile = profiles.get(r.personUid);
            return profile?.handle?.toLowerCase() === normalizedHandle;
        }
        return false;
    });

    if (!rollup) {
        return errorToolResult('Person not found in your audience.');
    }

    const profile = profiles.get(rollup.personUid);
    const notesDoc = await personEnrichmentsService.getNotes(ctx.viewerUid, rollup.personUid);

    const author =
        rollup.personUid === ANONYMOUS_REPLIER_UID
            ? toMcpAuthor(undefined, rollup.personUid, viewerLabels[rollup.personUid])
            : toMcpAuthor(profile, rollup.personUid, viewerLabels[rollup.personUid]);

    // Pull recent replies across the viewer's inbox and filter to this person.
    const qs = new URLSearchParams({
        rootAuthor: ctx.viewerUid,
        limit: String(MCP_SEARCH_SCAN_LIMIT),
    });
    const repliesRes = await callAntiphonyJson<{ items: AntiphonyPostView[]; nextCursor: string | null }>(
        ctx.c,
        'GET',
        `/api/v1/posts?${qs.toString()}`,
        { actingActor: ctx.viewerUid },
    );

    let recentReplies: McpReplySummaryItem[] = [];
    if (repliesRes.ok && repliesRes.data) {
        const matchingPosts = repliesRes.data.items.filter((p) => p.authorId === rollup.personUid);
        const composed = await composeRepliesForView(matchingPosts.slice(0, limit), {
            isRootAuthor: true,
        });
        recentReplies = composed.map((r) => formatReplySummary(r, viewerLabels));
    }

    return jsonToolResult({
        person: author,
        notes: notesDoc.notes,
        tags: notesDoc.tags,
        totalReplies: rollup.totalReplies,
        firstReplyAt: isoString(rollup.firstReplyAt),
        lastReplyDate: isoString(rollup.lastReplyAt),
        recentReplies,
    });
}

// ---------------------------------------------------------------------------
// Server factory
// ---------------------------------------------------------------------------

export function createVoxPopMcpServer(ctx: McpToolContext): McpServer {
    const server = new McpServer(
        { name: 'vox-pop', version: '0.1.0' },
        {
            instructions:
                'Read-only access to the signed-in creator’s Vox Pop prompts, audio reply transcripts, AI scores (sentiment, energy, engagement), and listener notes. Listener phone numbers and emails are omitted by design.',
        },
    );

    server.registerTool(
        'list_prompts',
        {
            title: 'List prompts',
            description:
                'List the creator’s prompts with reply counts, status, and transcripts so you can map a topic or episode to a promptId.',
            inputSchema: {
                status: z.enum(['live', 'archived', 'all']).optional().describe('Filter by prompt status (default all)'),
                limit: z.number().int().min(1).max(50).optional().describe('Max prompts to return (default 20, max 50)'),
                cursor: z.string().optional().describe('Pagination cursor from a previous call'),
            },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        },
        (input) => handleListPrompts(ctx, input),
    );

    server.registerTool(
        'search_replies',
        {
            title: 'Search replies',
            description:
                'Browse or search replies to the creator’s prompts by transcript text, promptId, read/archive status, date range, and AI scores (sentiment, energyLevel, minEngagementScore). Transcripts are truncated to 500 characters; call get_reply for the full transcript and playback link.',
            inputSchema: {
                promptId: z.string().optional().describe('Scope to one prompt (thread root postId)'),
                query: z.string().min(2).optional().describe('Case-insensitive substring match against reply transcripts'),
                status: z.enum(['live', 'archived', 'all']).optional().describe('Inbox status (default live)'),
                readStatus: z.enum(['all', 'read', 'unread']).optional().describe('Read-state filter (default all)'),
                dateFrom: z.string().optional().describe('ISO-8601 lower date bound'),
                dateTo: z.string().optional().describe('ISO-8601 upper date bound'),
                sentiment: z.enum(['Positive', 'Negative', 'Neutral']).optional().describe('AI sentiment filter'),
                energyLevel: z.enum(['High', 'Low', 'Neutral']).optional().describe('AI energy level filter'),
                minEngagementScore: z.number().min(1).max(10).optional().describe('Minimum AI engagement score (1–10)'),
                limit: z.number().int().min(1).max(50).optional().describe('Max replies to return (default 20, max 50)'),
                cursor: z.string().optional().describe('Pagination cursor (browse mode only)'),
            },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        },
        (input) => handleSearchReplies(ctx, input),
    );

    server.registerTool(
        'get_reply',
        {
            title: 'Get reply',
            description:
                'Fetch the full untruncated transcript, AI scores, creator notes, dashboard link, and short-lived playback URL for a single reply.',
            inputSchema: {
                replyId: z.string().min(1).describe('The reply postId'),
            },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        },
        (input) => handleGetReply(ctx, input),
    );

    server.registerTool(
        'get_person_history',
        {
            title: 'Get person history',
            description:
                'Look up a listener in the creator’s audience by personId or handle to see CRM notes, tags, reply counts, and their recent replies.',
            inputSchema: {
                personId: z.string().min(1).optional().describe('The listener’s author/person id'),
                handle: z.string().min(1).optional().describe('The listener’s handle (with or without leading @)'),
                limit: z.number().int().min(1).max(50).optional().describe('Max recent replies to include (default 20)'),
            },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        },
        (input) => handleGetPersonHistory(ctx, input),
    );

    return server;
}
