'use client';

import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { DashboardLink } from '@/components/layout/DashboardLink';
import type { ReplyView } from 'shared/types/views';
import { MessageSquare, ArrowLeft, ArrowRight, Archive, RotateCcw, Download, Copy, Check } from 'lucide-react';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import { Avatar, AvatarFallback } from '@vox-pop/ui/components/ui/avatar';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { PaneSection } from '@/components/layout/PaneSection';
import { IconButton } from '@vox-pop/ui/components/ui/icon-button';
import { Chip } from '@vox-pop/ui/components/ui/chip';
import { Notice } from '@vox-pop/ui/components/ui/notice';
import { Button } from '@vox-pop/ui/components/ui/button';
import { getInitials } from '@vox-pop/ui/lib/utils/get-initials';
import { formatDuration } from '@vox-pop/ui/lib/utils';
import { AudioDot, DOT_SIZE } from '@vox-pop/brand-ui';
import { NotesField } from '../NotesField';
import { FeatureUpsell } from '@/components/features/billing/FeatureUpsell';
import { RELATIONSHIPS_TAB_LABEL } from 'shared/types/people';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { phoneCallerLabel } from 'shared/utils/phone-mask';
import { applyReplyNotesToCaches } from '@/hooks/reply-cache';
import { preferredAudioUrl } from '@/lib/reply-audio';

interface ReplyDetailPanelProps {
    reply: ReplyView | null;
    onBack: () => void;
    /** Archive / restore. There is no delete — see `ReplyListItemMenu`. */
    onStatusChange?: (replyId: string, status: 'live' | 'archived') => void;
    /**
     * Title of the prompt this reply answers, for the context line (R9). The
     * list row's prompt pill only renders for accounts with 2+ prompts, so
     * without this the detail pane was the one place that never said what the
     * reply was replying to. Optional: a deep-linked reply can resolve before
     * (or outside of) the caller's prompt map, and the line still links out.
     */
    promptTitle?: string;
}

/** What `GET /replies/{id}/download` resolves to. See that route for the fallback. */
interface ReplyDownload {
    url: string;
    filename: string;
    format: 'mp3' | 'original';
}

export const ReplyDetailPanel = memo(function ReplyDetailPanel({ reply, onBack, onStatusChange, promptTitle }: ReplyDetailPanelProps) {
    const replyId = reply?.record.id;
    const authenticatedApi = useAuthenticatedApi();
    const queryClient = useQueryClient();
    const [isPreparingDownload, setIsPreparingDownload] = useState(false);
    const [downloadError, setDownloadError] = useState<string | null>(null);
    const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        setCopyState('idle');
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    }, [replyId]);

    useEffect(
        () => () => {
            if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        },
        [],
    );

    const handleCopyTranscript = useCallback(async () => {
        const text = reply?.transcription?.trim();
        if (!text) return;
        try {
            await navigator.clipboard.writeText(text);
            setCopyState('copied');
        } catch {
            setCopyState('error');
        }
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopyState('idle'), 2000);
    }, [reply?.transcription]);

    /**
     * Downloads go through the BFF rather than linking straight at the stored
     * blob, because the stored blob is the wrong answer twice over: it's
     * webm/opus (which Premiere, Pro Tools, and Logic won't import) named after
     * its content address. The route authorizes the request, resolves an mp3
     * rendition, and hands back the URL plus the filename it should land under.
     *
     * It has to be a fetch-then-navigate rather than an `<a href>` because the
     * link needs the session bearer, which an anchor cannot carry. The first
     * download of a given recording may transcode, hence the pending state.
     */
    const refreshedUrlRef = useRef<string | null>(null);

    const handleDownload = useCallback(async () => {
        if (!replyId) return;
        setIsPreparingDownload(true);
        setDownloadError(null);

        try {
            const download = await authenticatedApi.getData<ReplyDownload>(`/replies/${encodeURIComponent(replyId)}/download`);

            // `download` on the anchor is ignored cross-origin, which is fine:
            // the response sets `Content-Disposition: attachment` and wins, so
            // the browser saves the file and the dashboard stays put. That holds
            // for both formats. The BFF streams the mp3 rendition and the
            // `original` fallback alike through `/api/v1/media/{token}`,
            // because no upstream sets the header. (The fallback used to be the
            // stored blob's own URL, which has no such header, so the browser
            // navigated this tab to the audio instead: `docs/ux-audit-2026-07.md`
            // R11.)
            const a = document.createElement('a');
            a.href = download.url;
            a.download = download.filename;
            a.rel = 'noopener noreferrer';
            document.body.appendChild(a);
            a.click();
            a.remove();
        } catch (error) {
            console.error('[ReplyDetailPanel] Error preparing download:', error);
            setDownloadError('Could not prepare the download. Try again.');
        } finally {
            setIsPreparingDownload(false);
        }
    }, [replyId, authenticatedApi]);

    const handleSaveNotes = useCallback(async (notes: string) => {
        if (!replyId) return;

        try {
            // PATCH (not POST — there used to be a POST alias on core-api
            // but it was retired; this caller had been latently broken
            // since then). `patchData` returns null on the standard
            // `{success, data: null}` envelope for fire-and-forget ops.
            await authenticatedApi.patchData(`/replies/${encodeURIComponent(replyId)}/notes`, { notes });
        } catch (error) {
            console.error('[ReplyDetailPanel] Error saving notes:', error);
            throw error;
        }
        applyReplyNotesToCaches(queryClient, replyId, notes);
    }, [replyId, authenticatedApi, queryClient]);

    const playbackAudioUrl = reply ? preferredAudioUrl(reply) : null;

    const handlePlaybackError = useCallback((message: string | null) => {
        if (!message || !replyId || !playbackAudioUrl) return;
        // Refresh at most once per failing URL to replace an expired signed URL
        // without looping on genuinely corrupt media.
        if (refreshedUrlRef.current === playbackAudioUrl) return;
        refreshedUrlRef.current = playbackAudioUrl;
        void queryClient.invalidateQueries({ queryKey: ['replies-feed'] });
        void queryClient.invalidateQueries({ queryKey: ['replies'] });
        void queryClient.invalidateQueries({ queryKey: ['reply', replyId] });
    }, [replyId, playbackAudioUrl, queryClient]);

    if (!reply) {
        return (
            <div className="flex h-full items-center justify-center bg-background border-l border-border/50">
                <EmptyState
                    icon={MessageSquare}
                    title="No Reply Selected"
                    description="Select a reply from the list to view details."
                />
            </div>
        );
    }

    // Prefer the viewer's saved name from the People screen; fall back to handle,
    // masked phone caller label (`Caller ···4821`), or Anonymous.
    const handle =
        reply.viewerDisplayName ||
        reply.author.handle ||
        phoneCallerLabel(reply.author.phoneNumber) ||
        'Anonymous';
    const initials = getInitials(handle, 1);
    const joinDate = reply.author.createdAt ? new Date(reply.author.createdAt).toLocaleDateString() : null;
    const isArchived = reply.record.status === 'archived';

    return (
        <div className="flex flex-col h-full bg-background w-full border-l border-border">
            {/* Header with back button */}
            <PanelHeader
                /* The caller, not the word "Reply Detail". A type label tells
                   the user what kind of thing they are looking at, which they
                   already know — they tapped it. The instance is the useful
                   text, and the same `handle` fallback chain names the row in
                   the list, so the title does not change under them on select.
                   apps/mobile's `replies/[id]` already titles its native header
                   this way. */
                title={handle}
                titleAs="instance"
                left={
                    <IconButton
                        onClick={onBack}
                        // `md:hidden`, not `lg:` — WorkspaceLayout goes two-pane
                        // at md (768px), so a `lg:` hide left a Back arrow on
                        // screen between 768–1023px next to an already-visible
                        // list, where it only cleared the selection.
                        className="md:hidden -ml-1.5"
                        aria-label="Back to replies"
                    >
                        <ArrowLeft />
                    </IconButton>
                }
                right={onStatusChange ? (
                    <div className="flex items-center gap-1">
                        {isArchived ? (
                            <IconButton
                                onClick={() => onStatusChange(reply.record.id, 'live')}
                                aria-label="Restore reply"
                                title="Restore"
                            >
                                <RotateCcw />
                            </IconButton>
                        ) : (
                            <IconButton
                                onClick={() => onStatusChange(reply.record.id, 'archived')}
                                aria-label="Archive reply"
                                title="Archive"
                            >
                                <Archive />
                            </IconButton>
                        )}
                    </div>
                ) : undefined}
            />

            <div className="flex-1 overflow-y-auto">
                {/* Prompt context (R9) — the first thing in the pane, because
                    "which prompt is this answering?" is the question the pane
                    used to leave unanswered. Links to the prompt's own detail
                    pane using the same `?tab=…&promptId=…` deep-link shape
                    `PromptsTab`'s `useUrlSyncedSelection` reads. */}
                <div className="px-5 py-2 border-b border-border/50 text-xs text-muted-foreground">
                    <span>Reply to </span>
                    <DashboardLink
                        href={`/?tab=prompts&promptId=${encodeURIComponent(reply.record.promptId)}`}
                        className="font-medium text-foreground hover:text-primary hover:underline"
                    >
                        {promptTitle || 'Untitled prompt'}
                    </DashboardLink>
                </div>
                {/* Compact Profile Card */}
                <div className="px-5 py-4 border-b border-border">
                    <div className="flex items-center gap-3">
                        <Avatar className="h-11 w-11 shrink-0">
                            <AvatarFallback className="text-sm font-semibold bg-primary/10 text-primary">
                                {initials}
                            </AvatarFallback>
                        </Avatar>
                        <div className="flex-1 min-w-0">
                            <h3 className="font-semibold text-base">{handle}</h3>
                            <p className="text-xs text-muted-foreground">
                                {reply.author.handle ? 'Vox Pop account' : 'Phone number'}
                                {joinDate && ` · Joined ${joinDate}`}
                            </p>
                        </div>
                    </div>
                    {reply.author.handle && (
                        <DashboardLink
                            href={`/?tab=relationships&person=${encodeURIComponent(reply.author.handle)}`}
                            className="inline-flex items-center gap-1 mt-2 text-xs text-primary hover:underline"
                        >
                            View in {RELATIONSHIPS_TAB_LABEL}
                            <ArrowRight className="h-3 w-3" />
                        </DashboardLink>
                    )}
                </div>

                <div className="p-5 space-y-5">
                    {isArchived && (
                        <Notice
                            action={
                                onStatusChange && (
                                    <Button
                                        variant="link"
                                        className="h-auto p-0"
                                        onClick={() => onStatusChange(reply.record.id, 'live')}
                                    >
                                        Restore
                                    </Button>
                                )
                            }
                        >
                            This reply is archived.
                        </Notice>
                    )}

                    {/* Audio listen-dot — the panel's audio hero. The unified
                        AudioDot (DotMark + ListenDot) shared with public pages; here
                        it resolves the workspace coral (`--primary`) since the
                        dashboard never carries the editorial overlay. `audioUrl`
                        is required by ReplyRecordSchema, so the truthy guard is
                        defense-in-depth — it pairs the player with the same gate
                        protecting the download button below. */}
                    {playbackAudioUrl && (
                        <div className="flex flex-col items-center gap-4 py-2">
                            <AudioDot
                                className={DOT_SIZE.panel}
                                audioUrl={playbackAudioUrl}
                                peaks={reply.record.waveformPeaks}
                                subject="this reply"
                                onPlaybackError={handlePlaybackError}
                                mediaSession={{
                                    title: reply.author.displayName || handle,
                                    artist: 'Vox Pop reply',
                                }}
                            />
                            <div className="flex flex-col items-center gap-2">
                                <div className="flex items-center gap-3">
                                    <span className="text-xs tabular-nums text-muted-foreground">
                                        {formatDuration(reply.duration ?? 0)}
                                    </span>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        onClick={handleDownload}
                                        isLoading={isPreparingDownload}
                                        data-testid="reply-download-button"
                                    >
                                        {!isPreparingDownload && <Download className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" />}
                                        {isPreparingDownload ? 'Preparing…' : 'Download MP3'}
                                    </Button>
                                </div>
                                {downloadError && (
                                    <p role="status" className="text-xs text-destructive">
                                        {downloadError}
                                    </p>
                                )}
                            </div>
                        </div>
                    )}

                    {/* Transcription */}
                    <PaneSection
                        title="Transcription"
                        action={
                            reply.transcription ? (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => void handleCopyTranscript()}
                                    className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                                    data-testid="reply-copy-transcript-button"
                                >
                                    {copyState === 'copied' ? (
                                        <>
                                            <Check className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                                            Copied
                                        </>
                                    ) : (
                                        <>
                                            <Copy className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                                            Copy
                                        </>
                                    )}
                                </Button>
                            ) : undefined
                        }
                    >
                        <div className="p-3 rounded-lg bg-secondary/30 text-sm leading-relaxed border border-border/50">
                            {reply.transcription || (
                                <span className="text-muted-foreground italic">No transcription available yet.</span>
                            )}
                        </div>
                        {copyState !== 'idle' && (
                            <p role="status" aria-live="polite" className="sr-only">
                                {copyState === 'copied'
                                    ? 'Transcript copied to clipboard.'
                                    : 'Could not copy transcript.'}
                            </p>
                        )}
                    </PaneSection>

                    {/* The gate for `enrichment.ai-metadata`, on the surface where
                        its absence is otherwise invisible. Scoring is skipped
                        ingest-side for a free account, so the Insights block below
                        would simply not render — a blank where the reason belongs.
                        `aiStatus: 'gated'` is what distinguishes that from a reply
                        whose enrichment is still in flight. */}
                    {reply.aiStatus === 'gated' && (
                        <PaneSection title="Insights">
                            <FeatureUpsell feature="enrichment.ai-metadata" />
                        </PaneSection>
                    )}

                    {/*
                      * AI Insights (if available).
                      *
                      * `engagementScore` is compared against null, not tested
                      * for truthiness: a legitimate score of 0 is falsy, and
                      * bare `||` hid both this pill and — when it was the only
                      * insight present — the whole section (July audit R14).
                      * `ReplyListItem` has always got this right; this panel
                      * now matches it. The two string fields keep truthiness
                      * deliberately, so an empty string doesn't render a blank
                      * pill.
                      */}
                    {(reply.sentiment || reply.energyLevel || reply.engagementScore != null) && (
                        <PaneSection title="Insights">
                            <div className="flex flex-wrap gap-2">
                                {reply.sentiment && <Chip>{reply.sentiment}</Chip>}
                                {reply.energyLevel && <Chip>{reply.energyLevel} Energy</Chip>}
                                {reply.engagementScore != null && (
                                    <Chip>Engagement: {reply.engagementScore}/10</Chip>
                                )}
                            </div>
                        </PaneSection>
                    )}

                    {/* Reply Notes */}
                    <PaneSection title="Reply notes">
                        <NotesField
                            key={replyId}
                            initialValue={reply.notes || ''}
                            onSave={handleSaveNotes}
                            placeholder="Add private notes about this reply..."
                        />
                    </PaneSection>
                </div>
            </div>
        </div>
    );
});
