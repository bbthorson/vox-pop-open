'use client';

import React from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, MessageSquare, Users, Calendar, Clock, ExternalLink, Phone } from 'lucide-react';
import { formatDistanceToNow, format } from 'date-fns';
import { cn } from '@/lib/utils';
import { EmptyState } from '@/components/ui/EmptyState';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { Skeleton } from '@/components/ui/skeleton';
import { getInitials } from '@/lib/utils/get-initials';
import { TIMING } from '@/config/timing';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';
import type { EnrichedReplier, ReplyView } from 'shared/types';

interface PersonRepliesData {
    replies: ReplyView[];
    promptTitles: Record<string, string>;
}

interface PersonSignalsPanelProps {
    person: EnrichedReplier | null;
    personHandle: string | null;
    onBack?: () => void;
}

export function PersonSignalsPanel({
    person,
    personHandle,
    onBack,
}: PersonSignalsPanelProps) {
    const { authenticatedApi } = useAuth();
    const { data: repliesData, isLoading } = useQuery({
        queryKey: ['person-replies', personHandle],
        queryFn: () => authenticatedApi.get<PersonRepliesData>(`/people/${encodeURIComponent(personHandle!)}/replies`),
        enabled: !!personHandle,
        staleTime: TIMING.STALE_TIME.PERSON_REPLIES,
    });

    const replies = repliesData?.replies ?? [];
    const promptTitles = repliesData?.promptTitles ?? {};

    if (!person) {
        return (
            <div className="flex h-full items-center justify-center p-8 bg-background">
                <EmptyState
                    icon={Users}
                    title="Select a Contact"
                    description="Choose someone from the list to view their activity."
                />
            </div>
        );
    }

    const { profile } = person;
    const initials = getInitials(profile.handle);
    const lastReplyDate = new Date(person.lastReplyDate);
    const firstReplyDate = new Date(person.firstReplyAt);

    return (
        <div className="flex flex-col h-full bg-background w-full">
            {/* Header Bar */}
            <PanelHeader
                title="Activity"
                left={
                    <button
                        type="button"
                        onClick={onBack}
                        className="md:hidden p-1 -ml-1 rounded hover:bg-accent"
                        aria-label="Go back to people list"
                    >
                        <ArrowLeft className="h-4 w-4" />
                    </button>
                }
            />

            <div className="flex-1 overflow-y-auto">
                {/* Contact Card */}
                <div className="px-6 pt-5 pb-4 border-b border-border">
                    <div className="flex flex-col items-center text-center mb-4">
                        <Avatar className="h-14 w-14 mb-2">
                            <AvatarFallback className={cn(
                                "text-lg font-semibold",
                                profile.handle ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"
                            )}>
                                {initials}
                            </AvatarFallback>
                        </Avatar>
                        <h2 className="font-semibold text-lg">{profile.handle || 'Anonymous'}</h2>
                        {!profile.handle && person.phoneNumber && (
                            <p className="text-sm text-muted-foreground mt-0.5 flex items-center gap-1.5">
                                <Phone className="h-3.5 w-3.5" />
                                {person.phoneNumber}
                            </p>
                        )}
                        {profile.bio && (
                            <p className="text-xs text-muted-foreground mt-0.5">{profile.bio}</p>
                        )}
                    </div>

                    <div className="space-y-2 text-sm">
                        <div className="flex items-center gap-3">
                            <MessageSquare className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0" />
                            <span className="text-muted-foreground">Replies</span>
                            <span className="ml-auto font-medium">{person.totalReplies}</span>
                        </div>
                        <div className="flex items-center gap-3">
                            <Calendar className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0" />
                            <span className="text-muted-foreground">First Contact</span>
                            <span className="ml-auto font-medium">{format(firstReplyDate, 'MMM d, yyyy')}</span>
                        </div>
                        <div className="flex items-center gap-3">
                            <Clock className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0" />
                            <span className="text-muted-foreground">Last Active</span>
                            <span className="ml-auto font-medium">{formatDistanceToNow(lastReplyDate, { addSuffix: true })}</span>
                        </div>
                    </div>
                </div>

                {/* Activity Timeline */}
                <div className="px-4 py-2.5 border-b border-border bg-muted/30">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Activity {!isLoading && `(${replies.length})`}
                    </h3>
                </div>

                {isLoading ? (
                    <div className="p-4 space-y-3">
                        {[1, 2, 3].map(i => (
                            <div key={i} className="space-y-1.5">
                                <Skeleton className="h-3 w-32" />
                                <Skeleton className="h-4 w-full" />
                            </div>
                        ))}
                    </div>
                ) : replies.length === 0 ? (
                    <div className="flex flex-col items-center justify-center p-8">
                        <EmptyState
                            icon={MessageSquare}
                            title="No Activity"
                            description="No replies from this contact yet."
                        />
                    </div>
                ) : (
                    replies.map((reply) => {
                        const promptTitle = promptTitles[reply.record.promptId] || 'Unknown prompt';
                        return (
                            <ActivityTimelineItem
                                key={reply.record.id}
                                reply={reply}
                                promptTitle={promptTitle}
                            />
                        );
                    })
                )}
            </div>
        </div>
    );
}

/** A single reply in the activity timeline, linking to the Prompts tab */
function ActivityTimelineItem({ reply, promptTitle }: { reply: ReplyView; promptTitle: string }) {
    return (
        <Link
            href={`/dashboard?tab=prompts&promptId=${reply.record.promptId}&replyId=${reply.record.id}`}
            className="block px-4 py-3 border-b border-border/50 hover:bg-accent/50 transition-colors group"
        >
            <div className="flex items-start justify-between gap-2 mb-1">
                <div className="min-w-0 flex-1">
                    <p className="text-xs text-muted-foreground flex items-center gap-1">
                        Re: <span className="font-medium text-foreground/80 truncate">{promptTitle}</span>
                        <ExternalLink className="h-3 w-3 opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0" />
                    </p>
                </div>
                <span className="text-xs text-muted-foreground whitespace-nowrap flex-shrink-0">
                    {formatDistanceToNow(reply.record.createdAt, { addSuffix: true })}
                </span>
            </div>
            {reply.transcription && (
                <p className="text-sm text-muted-foreground line-clamp-2">{reply.transcription}</p>
            )}
            {!reply.isRead && (
                <span className="inline-block mt-1 w-2 h-2 rounded-full bg-primary" title="Unread" />
            )}
        </Link>
    );
}
