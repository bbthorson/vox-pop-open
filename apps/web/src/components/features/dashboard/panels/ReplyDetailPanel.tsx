'use client';

import React, { memo, useCallback, useState } from 'react';
import Link from 'next/link';
import type { ReplyView } from 'shared/types/views';
import { MessageSquare, ArrowLeft, ArrowRight, Archive, RotateCcw, Download } from 'lucide-react';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import { Avatar, AvatarFallback } from '@vox-pop/ui/components/ui/avatar';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { getInitials } from '@vox-pop/ui/lib/utils/get-initials';
import { formatDuration } from '@vox-pop/ui/lib/utils';
import { AudioDot, DOT_SIZE } from '@vox-pop/brand-ui';
import { NotesField } from '../NotesField';
import { FeatureUpsell } from '@/components/features/billing/FeatureUpsell';
import { RELATIONSHIPS_TAB_LABEL } from 'shared/types/people';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { phoneCallerLabel } from 'shared/utils/phone-mask';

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
    const [isPreparingDownload, setIsPreparingDownload] = useState(false);
    const [downloadError, setDownloadError] = useState<string | null>(null);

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
    const handleDownload = useCallback(async () => {
        if (!replyId) return;
        setIsPreparingDownload(true);
        setDownloadError(null);

        try {
            const download = await authenticatedApi.getData<ReplyDownload>(`/replies/${replyId}/download`);

            // `download` on the anchor is ignored cross-origin, which is fine:
            // the response sets `Content-Disposition` and wins. That header is
            // the BFF's own now — it streams the rendition through
            // `/api/v1/media/{token}` precisely because no upstream sets it any
            // more. On the `original` fallback neither applies and the browser
            // names the file from the URL — the pre-rendition behaviour.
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
            await authenticatedApi.patchData(`/replies/${replyId}/notes`, { notes });
        } catch (error) {
            console.error('[ReplyDetailPanel] Error saving notes:', error);
            throw error;
        }
    }, [replyId, authenticatedApi]);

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

    // A phone replier goes by `Caller ···4821`, never the full number — the
    // owner can reveal it from the person's detail panel.
    const handle = reply.author.handle || phoneCallerLabel(reply.author.phoneNumber) || 'Anonymous';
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
                    <button
                        type="button"
                        onClick={onBack}
                        // `md:hidden`, not `lg:` — WorkspaceLayout goes two-pane
                        // at md (768px), so a `lg:` hide left a Back arrow on
                        // screen between 768–1023px next to an already-visible
                        // list, where it only cleared the selection.
                        className="md:hidden -ml-2 p-2 rounded hover:bg-primary/10 text-muted-foreground hover:text-foreground transition-colors"
                        aria-label="Back to replies"
                    >
                        <ArrowLeft className="h-5 w-5" />
                    </button>
                }
                right={onStatusChange ? (
                    <div className="flex items-center gap-1">
                        {isArchived ? (
                            <button
                                type="button"
                                onClick={() => onStatusChange(reply.record.id, 'live')}
                                className="p-1.5 rounded hover:bg-primary/10 text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                                aria-label="Restore reply"
                                title="Restore"
                            >
                                <RotateCcw className="h-4 w-4" />
                            </button>
                        ) : (
                            <button
                                type="button"
                                onClick={() => onStatusChange(reply.record.id, 'archived')}
                                className="p-1.5 rounded hover:bg-primary/10 text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                                aria-label="Archive reply"
                                title="Archive"
                            >
                                <Archive className="h-4 w-4" />
                            </button>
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
                    <Link
                        href={`/?tab=prompts&promptId=${encodeURIComponent(reply.record.promptId)}`}
                        className="font-medium text-foreground hover:text-primary hover:underline"
                    >
                        {promptTitle || 'Untitled prompt'}
                    </Link>
                </div>
                {/* Archived Banner */}
                {isArchived && (
                    <div className="px-5 py-2 bg-muted/50 border-b border-border text-sm text-muted-foreground flex items-center justify-between">
                        <span>This reply is archived</span>
                        {onStatusChange && (
                            <button
                                type="button"
                                onClick={() => onStatusChange(reply.record.id, 'live')}
                                className="text-primary hover:underline text-sm cursor-pointer"
                            >
                                Restore
                            </button>
                        )}
                    </div>
                )}
                {/* Compact Profile Card */}
                <div className="px-5 py-4 border-b border-border">
                    <div className="flex items-center gap-3">
                        <Avatar className="h-11 w-11 flex-shrink-0">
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
                        <Link
                            href={`/?tab=relationships&person=${encodeURIComponent(reply.author.handle)}`}
                            className="inline-flex items-center gap-1 mt-2 text-xs text-primary hover:underline"
                        >
                            View in {RELATIONSHIPS_TAB_LABEL}
                            <ArrowRight className="h-3 w-3" />
                        </Link>
                    )}
                </div>

                <div className="p-5 space-y-5">
                    {/* Audio listen-dot — the panel's audio hero. The unified
                        AudioDot (DotMark + ListenDot) shared with public pages; here
                        it resolves the workspace coral (`--primary`) since the
                        dashboard never carries the editorial overlay. `audioUrl`
                        is required by ReplyRecordSchema, so the truthy guard is
                        defense-in-depth — it pairs the player with the same gate
                        protecting the download button below. */}
                    {reply.record.audioUrl && (
                        <div className="flex flex-col items-center gap-4 py-2">
                            <AudioDot
                                className={DOT_SIZE.panel}
                                audioUrl={reply.record.audioUrl}
                                peaks={reply.record.waveformPeaks}
                                subject="this reply"
                                mediaSession={{
                                    title: reply.author.displayName || handle,
                                    artist: 'Vox Pop reply',
                                }}
                            />
                            <div className="flex flex-col items-center gap-1">
                                <div className="flex items-center gap-3 text-xs text-muted-foreground">
                                    <span className="tabular-nums">{formatDuration(reply.duration ?? 0)}</span>
                                    <span aria-hidden>·</span>
                                    <button
                                        type="button"
                                        onClick={handleDownload}
                                        disabled={isPreparingDownload}
                                        className="inline-flex items-center gap-1.5 hover:text-foreground transition-colors cursor-pointer disabled:cursor-wait disabled:opacity-60"
                                    >
                                        <Download className="h-3.5 w-3.5" />
                                        {isPreparingDownload ? 'Preparing…' : 'Download'}
                                    </button>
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
                    <div>
                        <h4 className="font-semibold mb-2 text-xs uppercase tracking-wider text-muted-foreground">Transcription</h4>
                        <div className="p-3 rounded-lg bg-secondary/30 text-sm leading-relaxed border border-border/50">
                            {reply.transcription || (
                                <span className="text-muted-foreground italic">No transcription available yet.</span>
                            )}
                        </div>
                    </div>

                    {/* The gate for `enrichment.ai-metadata`, on the surface where
                        its absence is otherwise invisible. Scoring is skipped
                        ingest-side for a free account, so the Insights block below
                        would simply not render — a blank where the reason belongs.
                        `aiStatus: 'gated'` is what distinguishes that from a reply
                        whose enrichment is still in flight. */}
                    {reply.aiStatus === 'gated' && (
                        <div>
                            <h4 className="font-semibold mb-2 text-xs uppercase tracking-wider text-muted-foreground">Insights</h4>
                            <FeatureUpsell feature="enrichment.ai-metadata" />
                        </div>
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
                        <div>
                            <h4 className="font-semibold mb-2 text-xs uppercase tracking-wider text-muted-foreground">Insights</h4>
                            <div className="flex flex-wrap gap-2">
                                {reply.sentiment && (
                                    <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-muted text-muted-foreground">
                                        {reply.sentiment}
                                    </span>
                                )}
                                {reply.energyLevel && (
                                    <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-muted text-muted-foreground">
                                        {reply.energyLevel} Energy
                                    </span>
                                )}
                                {reply.engagementScore != null && (
                                    <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-muted text-muted-foreground">
                                        Engagement: {reply.engagementScore}/10
                                    </span>
                                )}
                            </div>
                        </div>
                    )}

                    {/* Reply Notes */}
                    <div>
                        <h4 className="font-semibold mb-2 text-xs uppercase tracking-wider text-muted-foreground">Reply Notes</h4>
                        <NotesField
                            key={replyId}
                            initialValue={reply.notes || ''}
                            onSave={handleSaveNotes}
                            placeholder="Add private notes about this reply..."
                        />
                    </div>
                </div>
            </div>
        </div>
    );
});
