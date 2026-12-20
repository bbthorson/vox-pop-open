'use client';

import React, { useState, useCallback } from 'react';
import { DashboardLink } from '@/components/layout/DashboardLink';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
    ArrowLeft, MessageSquare, Users, Calendar, Clock, ExternalLink,
    Phone, Plus,
} from 'lucide-react';
import { formatDistanceToNow, format } from 'date-fns';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import { Avatar, AvatarFallback, AvatarImage } from '@vox-pop/ui/components/ui/avatar';
import { Badge } from '@vox-pop/ui/components/ui/badge';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { PaneSection } from '@/components/layout/PaneSection';
import { IconButton } from '@vox-pop/ui/components/ui/icon-button';
import { Chip } from '@vox-pop/ui/components/ui/chip';
import { Input } from '@vox-pop/ui/components/ui/input';
import { MetaLabel } from '@vox-pop/ui/components/ui/meta-label';
import { Skeleton } from '@vox-pop/ui/components/ui/skeleton';
import { getInitials } from '@vox-pop/ui/lib/utils/get-initials';
import { TIMING } from '@/config/timing';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { NotesField } from '../NotesField';
import { DisplayNameField } from '../DisplayNameField';
import { personLabel } from '@/lib/person-label';
import { adaptPromptPage, adaptReplyPage } from '@vox-pop/bff-client/bff-reads';
import type { EnrichedReplier, ReplyView } from 'shared/types/views';
import { maskPhoneNumber } from 'shared/utils/phone-mask';
import { atprotoProfileUrl, relationshipBadgeLabel } from 'shared/types/people';
import { formatPhone } from '@vox-pop/web-auth/lib/phone-format';
import { PersonPromptsSection, PublicPageLink } from './PersonPrompts';
import { profilePublicUrl } from '@/lib/prompt-share';
import { personNotesPath, useActiveOrgId } from '../active-org';
import { applyViewerDisplayNameToReplyCaches } from '@/hooks/reply-cache';

interface ReplyFeedPage {
    items: ReplyView[];
    nextCursor: string | null;
}

interface RelationshipNotesData {
    notes: string;
    tags: string[];
    /** The viewer's own label for this person; '' when unset. */
    displayName: string;
}

const EMPTY_TAGS: string[] = [];
const EMPTY_PROMPT_TITLES: Record<string, string> = {};

// How many of the person's most recent replies to surface in the activity
// timeline. This is a preview (the authoritative all-time count lives in the
// contact-info "Total replies" row); a single feed page keeps it cheap.
const ACTIVITY_PAGE_SIZE = 50;

interface PersonDetailPanelProps {
    person: EnrichedReplier | null;
    onBack?: () => void;
    /** Open the drill-in's list of this person's own prompts. */
    onSeeAllPrompts?: () => void;
    /** Open one of this person's own prompts in the drill-in. */
    onOpenPrompt?: (promptId: string) => void;
}

const noop = () => {};

/**
 * Per-person detail pane for the People tab — folds today's PersonSignalsPanel
 * (activity timeline) and PersonProfilePanel (contact info + tags + notes)
 * into a single scrollable detail surface. Matches the 2-pane shell the
 * Replies and Prompts tabs already use.
 */
export function PersonDetailPanel({ person, onBack, onSeeAllPrompts = noop, onOpenPrompt = noop }: PersonDetailPanelProps) {
    const authenticatedApi = useAuthenticatedApi();
    // In an org context, notes and tags are the org's, shared by every member
    // (`specs/organizations.md` § 6 phase 4). The display label stays the
    // viewer's own, so it always reads and writes the personal route.
    const orgId = useActiveOrgId();
    const queryClient = useQueryClient();
    const [newTag, setNewTag] = useState('');
    // Both the activity timeline and per-viewer CRM notes key on the target's
    // immutable uid (`profile.id`) — not the mutable handle. Both are BFF
    // reads: notes at `/people/{uid}/notes`, activity as the viewer's
    // cross-prompt reply feed scoped to this author.
    const targetUid = person?.profile.id ?? null;

    // Activity = the viewer's reply feed, narrowed to this author.
    //
    // The BFF's feed takes no `authorUid` filter — it answers exactly one
    // question ("replies to MY prompts", the inbox), and Antiphony has no
    // by-replier query behind it. So the narrowing happens here, over a page of
    // the inbox. The page is over-fetched (a person's replies are a subset of
    // the inbox) and then sliced back to ACTIVITY_PAGE_SIZE, which is honest for
    // a "recent activity" panel and costs one request either way. A per-person
    // feed query is a BFF feature to add when someone's inbox is deep enough for
    // this to miss.
    const { data: feedData, isLoading: isLoadingReplies } = useQuery({
        queryKey: ['person-activity', targetUid],
        queryFn: async (): Promise<ReplyFeedPage> => {
            const page = adaptReplyPage(
                await authenticatedApi.getData<{ items: unknown[]; nextCursor: string | null }>(
                    '/replies/feed?limit=100',
                ),
            );
            return {
                items: page.items
                    .filter((r) => r.record.authorId === targetUid)
                    .slice(0, ACTIVITY_PAGE_SIZE),
                nextCursor: null,
            };
        },
        enabled: !!targetUid,
        staleTime: TIMING.STALE_TIME.PERSON_REPLIES,
    });

    // The feed returns replies, not prompt titles — derive the id→title map
    // from the viewer's own prompts (the same source the Replies tab uses).
    // Cached app-wide (not per-person) so switching contacts reuses it.
    const { data: promptTitles = EMPTY_PROMPT_TITLES } = useQuery({
        queryKey: ['person-prompt-titles'],
        queryFn: async () => {
            const page = adaptPromptPage(
                await authenticatedApi.getData<{ items: unknown[]; nextCursor: string | null }>(
                    '/prompts?limit=100',
                ),
            );
            const map: Record<string, string> = {};
            // Defensive: a malformed envelope (success:true with a null/empty
            // payload) shouldn't crash the panel — fall through to the
            // 'Unknown prompt' label instead.
            for (const p of page.items) map[p.record.id] = p.record.title;
            return map;
        },
        enabled: !!targetUid,
        staleTime: TIMING.STALE_TIME.PERSON_REPLIES,
    });

    const { data: crmData } = useQuery({
        queryKey: ['relationship-notes', targetUid, orgId],
        queryFn: async (): Promise<RelationshipNotesData> => {
            type NotesWire = { notes?: string; tags?: string[]; displayName?: string };
            const personal = authenticatedApi.getData<NotesWire>(personNotesPath(null, targetUid!));
            const shared = orgId ? authenticatedApi.getData<NotesWire>(personNotesPath(orgId, targetUid!)) : personal;
            const [mine, ours] = await Promise.all([personal, shared]);
            return {
                notes: ours.notes || '',
                tags: ours.tags || [],
                displayName: mine.displayName || '',
            };
        },
        enabled: !!targetUid,
        staleTime: TIMING.STALE_TIME.CRM_NOTES,
    });

    const replies = feedData?.items ?? [];
    const notes = crmData?.notes ?? '';
    const tags = crmData?.tags ?? EMPTY_TAGS;
    // The notes query owns the editable value; the list row's copy is the
    // fallback for the first render, before that query resolves.
    const displayName = crmData?.displayName ?? person?.viewerDisplayName ?? '';

    const handleSaveNotes = useCallback(async (newNotes: string) => {
        if (!targetUid) return;
        await authenticatedApi.post(personNotesPath(orgId, targetUid), { notes: newNotes });
        queryClient.setQueryData<RelationshipNotesData>(['relationship-notes', targetUid, orgId], prev => ({
            notes: newNotes,
            tags: prev?.tags ?? [],
            displayName: prev?.displayName ?? '',
        }));
    }, [targetUid, orgId, queryClient, authenticatedApi]);

    const handleSaveDisplayName = useCallback(async (newName: string) => {
        if (!targetUid) return;
        await authenticatedApi.post(personNotesPath(null, targetUid), { displayName: newName });
        queryClient.setQueryData<RelationshipNotesData>(['relationship-notes', targetUid, orgId], prev => ({
            notes: prev?.notes ?? '',
            tags: prev?.tags ?? EMPTY_TAGS,
            displayName: newName,
        }));
        // The label is rendered from the people list too — the row title, the
        // header here, sorting and search all read `viewerDisplayName`. Patch
        // every org-scoped variant of that cache (`['people-list', orgId]`)
        // rather than invalidating, so the rename shows up without a refetch.
        queryClient.setQueriesData<{ enrichedRepliers: EnrichedReplier[] }>(
            { queryKey: ['people-list'] },
            (prev) =>
                prev && {
                    enrichedRepliers: prev.enrichedRepliers.map((r) =>
                        r.profile.id === targetUid
                            ? { ...r, viewerDisplayName: newName || undefined }
                            : r,
                    ),
                },
        );
        // Also propagate into every mounted reply cache (Inbox feed, search,
        // prompt thread replies, open reply detail) so the rename shows up
        // immediately across all list and detail views.
        applyViewerDisplayNameToReplyCaches(queryClient, targetUid, newName);
    }, [targetUid, orgId, queryClient, authenticatedApi]);

    const handleAddTag = useCallback(async () => {
        const trimmed = newTag.trim();
        // Skip duplicate adds — same tag re-submitted is a no-op rather than
        // an array with two copies.
        if (!targetUid || !trimmed || tags.includes(trimmed)) {
            setNewTag('');
            return;
        }
        // Optimistic write — snapshot first so a failed POST rolls back
        // rather than leaving the UI showing a tag the backend never stored.
        const previous = queryClient.getQueryData<RelationshipNotesData>(['relationship-notes', targetUid, orgId]);
        const updatedTags = [...tags, trimmed];
        queryClient.setQueryData<RelationshipNotesData>(['relationship-notes', targetUid, orgId], prev => ({
            notes: prev?.notes ?? '',
            tags: updatedTags,
            displayName: prev?.displayName ?? '',
        }));
        setNewTag('');
        try {
            await authenticatedApi.post(personNotesPath(orgId, targetUid), { tags: updatedTags });
        } catch (err) {
            // Roll back to the pre-write snapshot (undefined clears the entry,
            // forcing a refetch of authoritative state on next read).
            queryClient.setQueryData(['relationship-notes', targetUid, orgId], previous);
            console.error('[PersonDetailPanel] failed to add tag:', err);
        }
    }, [targetUid, orgId, newTag, tags, queryClient, authenticatedApi]);

    const handleRemoveTag = useCallback(async (tagToRemove: string) => {
        if (!targetUid) return;
        // Optimistic write — snapshot first so a failed POST rolls back
        // rather than leaving the UI missing a tag still stored in the backend.
        const previous = queryClient.getQueryData<RelationshipNotesData>(['relationship-notes', targetUid, orgId]);
        const updatedTags = tags.filter(t => t !== tagToRemove);
        queryClient.setQueryData<RelationshipNotesData>(['relationship-notes', targetUid, orgId], prev => ({
            notes: prev?.notes ?? '',
            tags: updatedTags,
            displayName: prev?.displayName ?? '',
        }));
        try {
            await authenticatedApi.post(personNotesPath(orgId, targetUid), { tags: updatedTags });
        } catch (err) {
            queryClient.setQueryData(['relationship-notes', targetUid, orgId], previous);
            console.error('[PersonDetailPanel] failed to remove tag:', err);
        }
    }, [targetUid, orgId, tags, queryClient, authenticatedApi]);

    if (!person) {
        return (
            <div className="flex h-full items-center justify-center p-8 bg-background">
                <EmptyState
                    icon={Users}
                    title="Select a Contact"
                    description="Choose someone from the list to view their profile + activity."
                />
            </div>
        );
    }

    const { profile } = person;
    // Everything user-facing names the person the same way — see personLabel().
    // The label the field is editing wins over the list row's copy so the
    // header updates the moment a rename saves.
    const label = personLabel({ ...person, viewerDisplayName: displayName || undefined });
    const initials = getInitials(label);
    // Defensive date coercion — see ReplyListItem.tsx for the rationale.
    // Strict TimestampSchema should reject malformed inputs at the
    // boundary, but the consumer-level guard protects against future shape
    // changes and any non-schema-validated paths.
    const lastReplyDate = new Date(person.lastReplyDate);
    const hasValidLastReply = !!person.lastReplyDate && !Number.isNaN(lastReplyDate.getTime());
    const firstReplyDate = new Date(person.firstReplyAt);
    const hasValidFirstReply = !!person.firstReplyAt && !Number.isNaN(firstReplyDate.getTime());
    const joinDateRaw = profile.createdAt ? new Date(profile.createdAt) : null;
    const joinDate = joinDateRaw && !Number.isNaN(joinDateRaw.getTime())
        ? format(joinDateRaw, 'MMM d, yyyy')
        : 'Unknown';

    return (
        <div className="flex flex-col h-full bg-background w-full">
            <PanelHeader
                /* The person, not the word "Contact" — see the note in
                   ReplyDetailPanel. `personLabel` is what names them
                   everywhere else, including apps/mobile's native header. */
                title={label}
                titleAs="instance"
                left={
                    <IconButton onClick={onBack} className="md:hidden -ml-1.5" aria-label="Back to relationships">
                        <ArrowLeft />
                    </IconButton>
                }
            />

            <div className="flex-1 overflow-y-auto">
                {/* Profile header */}
                <div className="px-5 pt-6 pb-5 text-center border-b border-border">
                    <Avatar className="h-20 w-20 mx-auto mb-3">
                        {(profile.avatarUrl || person.atprotoProfile?.avatarUrl) && (
                            <AvatarImage
                                src={profile.avatarUrl || person.atprotoProfile?.avatarUrl}
                                alt=""
                            />
                        )}
                        <AvatarFallback className="text-2xl font-semibold bg-primary/10 text-primary">
                            {initials}
                        </AvatarFallback>
                    </Avatar>
                    <h2 className="font-semibold text-xl">{label}</h2>
                    {(() => {
                        const relLabel = relationshipBadgeLabel(person.atprotoRelationship, Boolean(orgId));
                        return relLabel ? (
                            <div className="mt-1.5">
                                <Badge variant="secondary" data-testid="person-detail-atproto-relationship">
                                    {relLabel}
                                </Badge>
                            </div>
                        ) : null;
                    })()}
                    {profile.phoneVerified === false && (
                        <div className="mt-1.5">
                            <Badge variant="outline" data-testid="person-detail-caller-unverified">
                                Caller ID not verified
                            </Badge>
                        </div>
                    )}
                    {/* When the viewer's own label is what's shown above, keep
                        the account handle visible — otherwise there's no way to
                        tell which account a renamed contact actually is. */}
                    {profile.handle && label !== profile.handle && (
                        <p className="text-sm text-muted-foreground mt-0.5">{profile.handle}</p>
                    )}
                    {profile.handle && (
                        <div className="mt-1">
                            <PublicPageLink
                                href={profilePublicUrl(profile.handle)}
                                label="View public profile"
                                testId="person-public-profile-link"
                            />
                        </div>
                    )}
                    {profile.bluesky && (
                        <div className="mt-1">
                            <PublicPageLink
                                href={atprotoProfileUrl(profile.bluesky)}
                                label={`@${profile.bluesky.handle} on Bluesky`}
                                testId="person-atproto-link"
                            />
                        </div>
                    )}
                    {!profile.handle && person.phoneNumber && (
                        <p className="text-sm text-muted-foreground mt-0.5 flex items-center justify-center gap-1.5">
                            <Phone className="h-3.5 w-3.5" />
                            {maskPhoneNumber(person.phoneNumber)}
                        </p>
                    )}
                    {(profile.bio || person.atprotoProfile?.bio) && (
                        <p className="text-sm text-muted-foreground mt-1">
                            {profile.bio || person.atprotoProfile?.bio}
                        </p>
                    )}
                </div>

                {/* Contact info */}
                <PaneSection title="Contact info" className="px-5 py-4 border-b border-border">
                    <div className="space-y-2.5 text-sm">
                        {person.phoneNumber && (
                            <PhoneContactRow phoneNumber={person.phoneNumber} />
                        )}
                        <ContactRow icon={Calendar} label="Joined" value={joinDate} />
                        <ContactRow icon={MessageSquare} label="Total replies" value={String(person.totalReplies)} />
                        {hasValidFirstReply && (
                            <ContactRow icon={Calendar} label="First contact" value={format(firstReplyDate, 'MMM d, yyyy')} />
                        )}
                        {hasValidLastReply && (
                            <ContactRow icon={Clock} label="Last active" value={formatDistanceToNow(lastReplyDate, { addSuffix: true })} />
                        )}
                    </div>
                </PaneSection>

                {/* Their own public prompts — the way into the drill-in.
                    Renders nothing unless they have a handle and live prompts. */}
                <PersonPromptsSection person={person} onSeeAll={onSeeAllPrompts} onOpenPrompt={onOpenPrompt} />

                {/* Name — the viewer's own label for this person. Private to
                    them: it never touches the target's profile. */}
                <PaneSection title="Name" className="px-5 py-4 border-b border-border">
                    <DisplayNameField
                        // Same remount-on-selection contract as NotesField
                        // below: without it the field keeps the previous
                        // contact's text when the selection changes.
                        key={person.profile.id}
                        initialValue={displayName}
                        onSave={handleSaveDisplayName}
                        placeholder={profile.handle ? 'Call them something else…' : 'Who is this?'}
                    />
                </PaneSection>

                {/* Tags */}
                <PaneSection title="Tags" className="px-5 py-4 border-b border-border">
                    {tags.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mb-2">
                            {tags.map(tag => (
                                <Chip
                                    key={tag}
                                    variant="removable"
                                    tone="primary"
                                    onRemove={() => handleRemoveTag(tag)}
                                    removeLabel={`Remove tag ${tag}`}
                                >
                                    {tag}
                                </Chip>
                            ))}
                        </div>
                    )}
                    <div className="flex items-center gap-1.5">
                        <Input
                            type="text"
                            value={newTag}
                            onChange={(e) => setNewTag(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && handleAddTag()}
                            placeholder="Add tag..."
                            aria-label="New tag"
                            size="sm"
                            className="flex-1"
                        />
                        <IconButton onClick={handleAddTag} disabled={!newTag.trim()} aria-label="Add tag">
                            <Plus />
                        </IconButton>
                    </div>
                </PaneSection>

                {/* Notes */}
                <PaneSection title="Notes" className="px-5 py-4 border-b border-border">
                    <NotesField
                        // `profile.id` is guaranteed unique; using `handle`
                        // would collapse all anonymous contacts to a single
                        // key and leave NotesField with stale state across
                        // them.
                        key={person.profile.id}
                        initialValue={notes}
                        onSave={handleSaveNotes}
                        placeholder="Add notes about this contact..."
                    />
                </PaneSection>

                {/* Activity timeline */}
                <section aria-labelledby="person-activity-heading">
                    <div className="px-5 py-2.5 border-b border-border bg-muted/30 flex items-center justify-between">
                        <MetaLabel as="h3" id="person-activity-heading">
                            Activity
                        </MetaLabel>
                        {/* The timeline is a preview: the latest replies on one feed
                            page, capped at ACTIVITY_PAGE_SIZE. A bare count here used
                            to contradict "Total replies" above for any active contact
                            (`docs/ux-audit-2026-07.md` C8), so say which it is. */}
                        {!isLoadingReplies && (
                            <span className="text-xs text-muted-foreground tabular-nums">
                                {replies.length < person.totalReplies
                                    ? `Latest ${replies.length} of ${person.totalReplies}`
                                    : replies.length}
                            </span>
                        )}
                    </div>

                    {isLoadingReplies ? (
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
                                title="No activity"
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
                </section>
            </div>
        </div>
    );
}

function ContactRow({ icon: Icon, label, value }: { icon: React.ElementType; label: string; value: string }) {
    return (
        <div className="flex items-center gap-3">
            <Icon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            <span className="text-muted-foreground">{label}</span>
            <span className="ml-auto font-medium">{value}</span>
        </div>
    );
}

/**
 * The phone row, masked until the creator asks for the number.
 *
 * The full number is the creator's to use (calling a guest back), but it is a
 * member of the public's personal number, so it should not sit on screen by
 * default — a screen share or a shoulder is enough to leak it. Reveal is
 * per-visit local state: navigating away masks it again.
 */
function PhoneContactRow({ phoneNumber }: { phoneNumber: string }) {
    const [revealed, setRevealed] = useState(false);
    return (
        <div className="flex items-center gap-3">
            <Phone className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            <span className="text-muted-foreground">Phone</span>
            <span className="ml-auto font-medium">
                {revealed ? formatPhone(phoneNumber) : maskPhoneNumber(phoneNumber)}
            </span>
            <button
                type="button"
                onClick={() => setRevealed((r) => !r)}
                aria-label={revealed ? 'Hide phone number' : 'Show phone number'}
                className="text-xs text-muted-foreground hover:text-foreground underline-offset-2 hover:underline"
            >
                {revealed ? 'Hide' : 'Show'}
            </button>
        </div>
    );
}

/**
 * Activity timeline item — clicking opens the reply in the cross-prompt
 * Inbox feed, scoped to the originating prompt. Phase 6 retires the
 * Prompts tab so links point at `?tab=inbox` directly.
 */
function ActivityTimelineItem({ reply, promptTitle }: { reply: ReplyView; promptTitle: string }) {
    const createdAt = new Date(reply.record.createdAt);
    const hasValidCreatedAt = !!reply.record.createdAt && !Number.isNaN(createdAt.getTime());
    return (
        <DashboardLink
            href={`/?tab=inbox&promptId=${reply.record.promptId}&replyId=${reply.record.id}`}
            className="block px-5 py-3 border-b border-border/50 hover:bg-accent/10 transition-colors group"
        >
            <div className="flex items-start justify-between gap-2 mb-1">
                <div className="min-w-0 flex-1">
                    <p className="text-xs text-muted-foreground flex items-center gap-1">
                        Re: <span className="font-medium text-foreground/80 truncate">{promptTitle}</span>
                        <ExternalLink className="h-3 w-3 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                    </p>
                </div>
                {hasValidCreatedAt && (
                    <span
                        className="text-xs text-muted-foreground whitespace-nowrap shrink-0"
                        // Wall-clock-dependent; see ReplyListItem's timestamp.
                        suppressHydrationWarning
                    >
                        {formatDistanceToNow(createdAt, { addSuffix: true })}
                    </span>
                )}
            </div>
            {reply.transcription && (
                <p className="text-sm text-muted-foreground line-clamp-2">{reply.transcription}</p>
            )}
            {!reply.isRead && (
                <span className="inline-block mt-1 w-2 h-2 rounded-full bg-primary" title="Unread" />
            )}
        </DashboardLink>
    );
}
