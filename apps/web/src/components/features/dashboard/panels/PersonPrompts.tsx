'use client';

import React from 'react';
import { ArrowLeft, ChevronRight, ExternalLink, FileAudio, MessageSquare } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { AudioDot, DOT_SIZE } from '@vox-pop/brand-ui';
import { Avatar, AvatarFallback, AvatarImage } from '@vox-pop/ui/components/ui/avatar';
import { Button } from '@vox-pop/ui/components/ui/button';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import { IconButton } from '@vox-pop/ui/components/ui/icon-button';
import { MetaLabel } from '@vox-pop/ui/components/ui/meta-label';
import { Skeleton } from '@vox-pop/ui/components/ui/skeleton';
import { getInitials } from '@vox-pop/ui/lib/utils/get-initials';
import { DashboardListRow } from '@/components/layout/DashboardListRow';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { personLabel } from '@/lib/person-label';
import { profilePublicUrl, theirPromptPublicUrl } from '@/lib/prompt-share';
import {
    usePersonPrompt,
    usePersonPromptsList,
    usePersonPromptsPreview,
} from '@/hooks/use-person-prompts';
import type { EnrichedReplier, PromptView } from 'shared/types/views';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { ReplyToTheirPrompt } from './ReplyToTheirPrompt';

/**
 * The Relationships drill-in: a person's own public prompts
 * (`specs/drafts/relationship-prompt-depth.md` § 4).
 *
 * **Public data only, at every level** (§ 4.3). These components are handed the
 * person for their name, handle and avatar and nothing else is read off it: no
 * phone row, no notes, no tags, no "replied to your prompt" activity. That
 * private side of the relationship stays on `PersonDetailPanel`'s own sections.
 */

/** A person qualifies by having a handle. `''` is the caller-ID marker, not a handle. */
export function publicAuthorUid(person: EnrichedReplier | null): string | null {
    return person && person.profile.handle ? person.profile.id : null;
}

function promptAge(prompt: PromptView): string | null {
    const created = new Date(prompt.record.createdAt);
    return Number.isNaN(created.getTime()) ? null : formatDistanceToNow(created, { addSuffix: true });
}

function replyCountLabel(count: number): string {
    return `${count} ${count === 1 ? 'reply' : 'replies'}`;
}

function PersonPromptRow({ prompt, onSelect }: { prompt: PromptView; onSelect: () => void }) {
    const age = promptAge(prompt);
    return (
        <DashboardListRow
            testId="person-prompt-row"
            onSelect={onSelect}
            title={<span className="truncate">{prompt.record.title || '(untitled)'}</span>}
            metaLine={
                <span className="text-xs text-muted-foreground">
                    {/* Wall-clock-dependent; see ReplyListItem's timestamp. */}
                    {age && <span suppressHydrationWarning>{age} · </span>}
                    {replyCountLabel(prompt.replyCount)}
                </span>
            }
            rightSlot={<ChevronRight className="h-4 w-4 text-muted-foreground" />}
        />
    );
}

/**
 * The "Prompts" section of `PersonDetailPanel`: the three newest, plus "See
 * all". Renders nothing at all for a person without a handle, with no live
 * prompts, while loading, or when the read fails. It is a convenience and must
 * never put the panel into an error state (§ 4.1).
 */
export function PersonPromptsSection({
    person,
    onSeeAll,
    onOpenPrompt,
}: {
    person: EnrichedReplier;
    onSeeAll: () => void;
    onOpenPrompt: (promptId: string) => void;
}) {
    const { data: prompts } = usePersonPromptsPreview(publicAuthorUid(person));
    if (!prompts || prompts.length === 0) return null;

    return (
        <section aria-labelledby="person-prompts-heading" className="border-b border-border" data-testid="person-prompts-section">
            <div className="px-5 py-2.5 border-b border-border bg-muted/30">
                <MetaLabel as="h3" id="person-prompts-heading">
                    Prompts
                </MetaLabel>
            </div>
            {prompts.map((prompt) => (
                <PersonPromptRow
                    key={prompt.record.id}
                    prompt={prompt}
                    onSelect={() => onOpenPrompt(prompt.record.id)}
                />
            ))}
            <DashboardListRow
                testId="person-prompts-see-all"
                onSelect={onSeeAll}
                title={<span className="text-sm text-primary">See all</span>}
                rightSlot={<ChevronRight className="h-4 w-4 text-muted-foreground" />}
            />
        </section>
    );
}

/**
 * A link out to apps/public, in a new tab: their public profile or one of their
 * prompts as their audience sees it. Recording a reply happens in the dashboard
 * (as the signed-in creator); the public page signs people in by phone instead.
 */
export function PublicPageLink({ href, label, testId }: { href: string; label: string; testId?: string }) {
    return (
        <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            data-testid={testId}
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground underline-offset-2 hover:underline"
        >
            {label}
            <ExternalLink className="h-3 w-3" aria-hidden />
        </a>
    );
}

/** Who the drill-in is about: avatar, the viewer's name for them, and their handle. */
function PersonIdentity({ person }: { person: EnrichedReplier }) {
    const label = personLabel(person);
    const { profile } = person;
    return (
        <div className="flex items-center gap-3 min-w-0" data-testid="person-identity">
            <Avatar className="h-9 w-9 flex-shrink-0">
                {profile.avatarUrl && <AvatarImage src={profile.avatarUrl} alt="" />}
                <AvatarFallback className="text-sm font-semibold bg-primary/10 text-primary">
                    {getInitials(label)}
                </AvatarFallback>
            </Avatar>
            <div className="min-w-0">
                <p className="font-medium truncate">{label}</p>
                {profile.handle && label !== profile.handle && (
                    <p className="text-xs text-muted-foreground truncate">{profile.handle}</p>
                )}
                {profile.handle && (
                    <PublicPageLink
                        href={profilePublicUrl(profile.handle)}
                        label="View public profile"
                        testId="person-public-profile-link"
                    />
                )}
            </div>
        </div>
    );
}

/**
 * The drill-in's back button. Unlike the profile level's, it shows at every
 * width: on desktop the person list stays beside it, but this level replaced
 * the person's profile in the detail pane, and the only way back to it is here.
 */
function BackButton({ onBack, label }: { onBack: () => void; label: string }) {
    return (
        <IconButton onClick={onBack} className="-ml-1.5" aria-label={label}>
            <ArrowLeft />
        </IconButton>
    );
}

/** List level: every live prompt by this person, newest first. */
export function PersonPromptsPanel({
    person,
    onOpenPrompt,
    onBack,
}: {
    person: EnrichedReplier;
    onOpenPrompt: (promptId: string) => void;
    onBack: () => void;
}) {
    const label = personLabel(person);
    const { data, isLoading, isError, refetch, hasNextPage, fetchNextPage, isFetchingNextPage } =
        usePersonPromptsList(publicAuthorUid(person));
    const prompts = data?.pages.flatMap((page) => page.items) ?? [];

    return (
        <div className="flex flex-col h-full bg-background w-full" data-testid="person-prompts-panel">
            <PanelHeader
                title={`${label}'s prompts`}
                titleAs="instance"
                left={<BackButton onBack={onBack} label={`Back to ${label}`} />}
            />
            <div className="flex-1 overflow-y-auto">
                <div className="px-5 py-4 border-b border-border">
                    <PersonIdentity person={person} />
                </div>
                {isLoading ? (
                    <div className="p-4 space-y-3">
                        {[1, 2, 3].map((i) => (
                            <div key={i} className="space-y-1.5">
                                <Skeleton className="h-4 w-48" />
                                <Skeleton className="h-3 w-24" />
                            </div>
                        ))}
                    </div>
                ) : isError ? (
                    <div className="p-8">
                        <EmptyState
                            icon={FileAudio}
                            title="Couldn't load prompts"
                            description="Something went wrong loading their prompts."
                            action={{ label: 'Try again', onClick: () => refetch() }}
                        />
                    </div>
                ) : prompts.length === 0 ? (
                    <div className="p-8">
                        <EmptyState icon={FileAudio} title="No prompts" description={`${label} hasn't published any prompts.`} />
                    </div>
                ) : (
                    <>
                        {prompts.map((prompt) => (
                            <PersonPromptRow
                                key={prompt.record.id}
                                prompt={prompt}
                                onSelect={() => onOpenPrompt(prompt.record.id)}
                            />
                        ))}
                        {hasNextPage && (
                            <div className="p-4 flex justify-center">
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => fetchNextPage()}
                                    disabled={isFetchingNextPage}
                                >
                                    {isFetchingNextPage ? 'Loading…' : 'Load more'}
                                </Button>
                            </div>
                        )}
                    </>
                )}
            </div>
        </div>
    );
}

/** Detail level: one prompt, playable. */
export function PersonPromptDetailPanel({
    person,
    promptId,
    onBack,
}: {
    person: EnrichedReplier;
    promptId: string;
    onBack: () => void;
}) {
    const label = personLabel(person);
    const { data: prompt, isLoading, isError, refetch } = usePersonPrompt(publicAuthorUid(person), promptId);
    // Replying is for someone else's prompt. The drill-in only reaches other
    // people, but a contact row can only ever be checked, not trusted, here.
    const authState = useAuthState();
    const viewerUid = authState.status === 'signed-in' ? authState.user.uid : null;
    const canReply = !!prompt && !!viewerUid && prompt.record.authorId !== viewerUid;
    const age = prompt ? promptAge(prompt) : null;

    return (
        <div className="flex flex-col h-full bg-background w-full" data-testid="person-prompt-detail-panel">
            <PanelHeader
                title={prompt?.record.title || `${label}'s prompt`}
                titleAs="instance"
                left={<BackButton onBack={onBack} label={`Back to ${label}'s prompts`} />}
            />
            <div className="flex-1 overflow-y-auto">
                {isLoading ? (
                    <div className="p-6 space-y-4">
                        <Skeleton className="h-6 w-2/3" />
                        <Skeleton className="h-32 w-32 rounded-full mx-auto" />
                    </div>
                ) : isError ? (
                    <div className="p-8">
                        <EmptyState
                            icon={FileAudio}
                            title="Couldn't load this prompt"
                            description="Something went wrong loading it."
                            action={{ label: 'Try again', onClick: () => refetch() }}
                        />
                    </div>
                ) : !prompt ? (
                    <div className="p-8">
                        <EmptyState
                            icon={FileAudio}
                            title="Prompt not available"
                            description={`It may have been archived or removed by ${label}.`}
                        />
                    </div>
                ) : (
                    <div className="px-5 py-6 space-y-6">
                        <PersonIdentity person={person} />
                        <div>
                            <h2 className="text-xl font-semibold">{prompt.record.title || '(untitled)'}</h2>
                            {prompt.record.description && (
                                <p className="text-sm text-muted-foreground whitespace-pre-line mt-1">
                                    {prompt.record.description}
                                </p>
                            )}
                        </div>
                        {prompt.record.audioUrl && (
                            <div className="flex flex-col items-center py-2">
                                <AudioDot
                                    className={DOT_SIZE.panel}
                                    audioUrl={prompt.record.audioUrl}
                                    peaks={prompt.record.waveformPeaks}
                                    subject={prompt.record.title || 'prompt'}
                                    mediaSession={{ title: prompt.record.title || 'Prompt', artist: label }}
                                />
                            </div>
                        )}
                        <p className="text-sm text-muted-foreground flex items-center gap-1.5">
                            <MessageSquare className="h-3.5 w-3.5" />
                            {replyCountLabel(prompt.replyCount)}
                            {age && <span suppressHydrationWarning> · {age}</span>}
                        </p>
                        {person.profile.handle && (
                            <PublicPageLink
                                href={theirPromptPublicUrl(person.profile.handle, prompt.record.id)}
                                label="View on their public page"
                                testId="person-prompt-public-link"
                            />
                        )}
                        {canReply && (
                            <div className="border-t border-border pt-5">
                                <ReplyToTheirPrompt
                                    // A fresh recorder per prompt: no take carries over.
                                    key={prompt.record.id}
                                    promptId={prompt.record.id}
                                    recipientLabel={label}
                                />
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
