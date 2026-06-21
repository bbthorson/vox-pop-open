'use client';

import React, { useState, useRef, useCallback, useEffect } from 'react';
import type { ReplyView, PromptView } from 'shared/types/views';
import { MessageSquare, ArrowLeft, Link as LinkIcon } from 'lucide-react';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import AudioPlayer from '@/components/audio/DynamicAudioPlayer';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Button } from '@vox-pop/ui/components/ui/button';
import { toast } from 'sonner';
import { ReplyList } from './ReplyList';
import { Badge } from '@vox-pop/ui/components/ui/badge';
import { PromptActionBar } from './PromptActionBar';
import { getAudioProxyUrl } from '@/config/dashboard';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';

const ReplyDetailPanel = dynamic(
    () => import('./panels/ReplyDetailPanel').then(m => m.ReplyDetailPanel),
    { loading: () => null }
);

interface ReplyInteractiveFeedProps {
    prompt: PromptView;
    replies: ReplyView[];
}

export function ReplyInteractiveFeed({ prompt, replies }: ReplyInteractiveFeedProps) {
    const [selectedReply, setSelectedReply] = useState<ReplyView | null>(null);
    const [playingId, setPlayingId] = useState<string | null>(null);
    const audioRef = useRef<HTMLAudioElement | null>(null);
    // ⚡ Bolt Optimization: Cleanup audio on unmount to prevent memory leaks and zombie playback
    useEffect(() => {
        return () => {
            if (audioRef.current) {
                audioRef.current.pause();
                audioRef.current = null;
            }
        };
    }, []);

    const [isDetailsOpen, setIsDetailsOpen] = useState(true); // Default open to show context

    // Keep track of the latest playingId for the callback
    const playingIdRef = useRef(playingId);
    playingIdRef.current = playingId;

    const handleReplySelect = useCallback((reply: ReplyView) => {
        setSelectedReply(reply);
    }, []);

    const handleBack = useCallback(() => {
        setSelectedReply(null);
    }, []);

    // Audio Handling
    const togglePlay = useCallback((reply: ReplyView, e?: React.MouseEvent) => {
        e?.stopPropagation();
        const currentPlayingId = playingIdRef.current;

        if (currentPlayingId === reply.record.id) {
            setPlayingId(null);
            if (audioRef.current) audioRef.current.pause();
        } else {
            // Defense in depth — `audioUrl` is required by ReplyRecordSchema,
            // but skip playback if a schema bypass ever lets an empty URL
            // through (would otherwise produce a network request to
            // `/api/v1/audio?url=`).
            if (!reply.record.audioUrl) return;
            // ⚡ Bolt Optimization: Reuse the same Audio instance instead of creating new ones.
            // This reduces object allocation and garbage collection overhead during list interactions.
            if (!audioRef.current) {
                audioRef.current = new Audio();
            } else {
                audioRef.current.pause();
            }

            audioRef.current.src = getAudioProxyUrl(reply.record.audioUrl);
            audioRef.current.onended = () => setPlayingId(null);

            // Handle potential play interruptions (e.g. quick switching)
            const playPromise = audioRef.current.play();
            if (playPromise !== undefined) {
                playPromise.catch(error => {
                    // Auto-play was prevented or interrupted, likely due to user interaction or quick switching.
                    // We can safely ignore abort errors.
                    if (error.name !== 'AbortError') {
                        console.error("Playback failed:", error);
                    }
                });
            }

            setPlayingId(reply.record.id);
        }
    }, []);

    const isActive = prompt.record.status === 'live';

    return (
        <div className="flex w-full h-full absolute inset-0 md:static">
            {/* Panel 2: Replies List */}
            <div
                className={`
            flex-1 bg-background flex flex-col h-full border-r border-border transition-transform duration-300 absolute inset-0 md:static
            ${selectedReply ? '-translate-x-full md:translate-x-0' : 'translate-x-0 md:translate-x-0'}
            md:w-1/2 lg:flex-1
        `}
            >
                <div className="border-b border-border bg-card/50 backdrop-blur-sm sticky top-0 z-10 flex flex-col">
                    <div className="px-4 py-3 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 overflow-hidden">
                            <Link href="/dashboard" className="md:hidden p-2 -ml-2 rounded-full hover:bg-accent flex-shrink-0" aria-label="Go back to dashboard">
                                <ArrowLeft className="h-5 w-5" />
                            </Link>
                            <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                    <h2 className="font-semibold text-lg line-clamp-1">{prompt.record.title}</h2>
                                    {!isActive && <Badge variant="secondary" className="text-xs">Archived</Badge>}
                                </div>
                                <p className="text-sm text-muted-foreground">
                                    {replies.length} replies
                                </p>
                            </div>
                        </div>
                        <div className="flex items-center gap-1 flex-shrink-0">
                            <PromptActionBar prompt={prompt} size="default" />
                            {prompt.record.audioUrl && (
                                <button
                                    type="button"
                                    onClick={() => setIsDetailsOpen(!isDetailsOpen)}
                                    className={`text-xs px-2 py-1 rounded hover:bg-accent cursor-pointer ${isDetailsOpen ? 'text-primary' : 'text-muted-foreground'}`}
                                >
                                    {isDetailsOpen ? 'Hide' : 'Details'}
                                </button>
                            )}
                        </div>
                    </div>

                    {/* Collapsible Prompt Details */}
                    {isDetailsOpen && (
                        <div className="px-4 pb-4 animate-in slide-in-from-top-2 duration-200">
                            {prompt.record.audioUrl && (
                                <div className="mb-3">
                                    <AudioPlayer
                                        audioUrl={getAudioProxyUrl(prompt.record.audioUrl)}
                                        peaks={prompt.record.waveformPeaks}
                                        // key changes when prompt changes to reset player state
                                        key={prompt.record.id}
                                        mediaSession={{
                                            title: prompt.record.title,
                                            artist: prompt.author.displayName || prompt.author.handle || 'Vox Pop',
                                        }}
                                    />
                                </div>
                            )}
                            {prompt.record.description && (
                                <div className="text-sm text-muted-foreground bg-secondary/30 p-3 rounded-md mb-3">
                                    {prompt.record.description}
                                </div>
                            )}
                            {prompt.record.transcription && (
                                <div className="text-sm border-l-2 border-primary/20 pl-3 py-1 italic text-muted-foreground line-clamp-3">
                                    &quot;{prompt.record.transcription}&quot;
                                </div>
                            )}
                        </div>
                    )}
                </div>

                <div className="flex-1 overflow-y-auto">
                    {replies.length === 0 ? (
                        <div className="flex flex-col items-center justify-center p-8 h-full">
                            <EmptyState
                                icon={MessageSquare}
                                title="Share Your Prompt"
                                description="Share the link with others to start receiving voice replies."
                            />
                            <Button
                                variant="default"
                                className="mt-4 gap-2"
                                onClick={async () => {
                                    const handle = prompt.author?.handle || prompt.author?.id;
                                    const cleanHandle = handle.replace(/^@/, '');
                                    // Public capture page lives on apps/public (prompts. host),
                                    // not the inbox origin — use the configured public base.
                                    const url = `${APP_CONFIG.PUBLIC_BASE_URL}/@${cleanHandle}/${prompt.record.id}`;
                                    await navigator.clipboard.writeText(url);
                                    toast.success("Link copied to clipboard");
                                }}
                            >
                                <LinkIcon className="h-4 w-4" />
                                Share Prompt Link
                            </Button>
                        </div>
                    ) : (
                        <ReplyList
                            replies={replies}
                            selectedReplyId={selectedReply?.record.id}
                            playingId={playingId}
                            onSelect={handleReplySelect}
                            onTogglePlay={togglePlay}
                        />
                    )}
                </div>
            </div>

            {/* Panel 3: Detail View */}
            <div
                className={`
            absolute inset-0 z-20 bg-background transition-transform duration-300 md:static md:w-96 md:border-l md:border-border
            ${selectedReply ? 'translate-x-0 md:translate-x-0' : 'translate-x-full md:translate-x-0'}
            md:block
        `}
            >
                <ReplyDetailPanel
                    reply={selectedReply}
                    onBack={handleBack}
                />
            </div>
        </div>
    );
}
