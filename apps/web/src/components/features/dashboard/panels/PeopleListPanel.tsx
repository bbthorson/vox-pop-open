'use client';

import React, { memo, useState, useMemo } from 'react';
import { UserCircle, ChevronRight, Phone, Search } from 'lucide-react';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { ListControls } from '@/components/layout/ListControls';
import { PEOPLE_SORT_OPTIONS, type PeopleSortKey } from '@/config/dashboard-controls';
import { DashboardListRow } from '@/components/layout/DashboardListRow';
import { personLabel, personLabelOrEmpty } from '@/lib/person-label';
import type { EnrichedReplier } from 'shared/types/views';

interface PeopleListPanelProps {
    /** Ref to the scroll container — lets the parent reset scroll to top. */
    scrollRef?: React.Ref<HTMLDivElement>;
    enrichedRepliers: EnrichedReplier[];
    selectedPersonId?: string;
    onSelectPerson: (replier: EnrichedReplier) => void;
}

export function PeopleListPanel({ scrollRef, enrichedRepliers, selectedPersonId, onSelectPerson }: PeopleListPanelProps) {
    const [sortBy, setSortBy] = useState<PeopleSortKey>('recent');
    const [query, setQuery] = useState('');

    const sorted = useMemo(() => {
        const q = query.trim().toLowerCase();
        // Client-side filter against the in-memory list. Mirrors Performance's
        // pattern — the list is already fully loaded (people/list returns
        // the whole roster), so there's no win from a server-side query and
        // the filter is responsive even on slow networks. Searches the name
        // as displayed (so a creator finds a phone contact by the label they
        // gave it) and the phone number; both are sometimes blank.
        const filtered = q
            ? enrichedRepliers.filter((r) =>
                  personLabelOrEmpty(r).toLowerCase().includes(q) ||
                  (r.phoneNumber ?? '').toLowerCase().includes(q),
              )
            : enrichedRepliers;
        return [...filtered].sort((a, b) => {
            switch (sortBy) {
                case 'replies':
                    return b.totalReplies - a.totalReplies;
                case 'name': {
                    // Sorts by what's on screen. Unnamed people sort last
                    // instead of clumping at the top on the empty string —
                    // "Anonymous" isn't a name anyone chose, so it shouldn't
                    // win the alphabet.
                    const an = personLabelOrEmpty(a);
                    const bn = personLabelOrEmpty(b);
                    if (!an !== !bn) return an ? -1 : 1;
                    return an.localeCompare(bn);
                }
                case 'recent':
                default:
                    return new Date(b.lastReplyDate).getTime() - new Date(a.lastReplyDate).getTime();
            }
        });
    }, [enrichedRepliers, sortBy, query]);

    if (enrichedRepliers.length === 0) {
        return (
            <div className="flex flex-col h-full">
                <PanelHeader title="Relationships" />
                <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
                    <EmptyState
                        icon={UserCircle}
                        title="Your audience lives here"
                        description="When people reply to your prompts, they'll appear here as contacts. You can tag them, add notes, and track their engagement over time."
                    />
                    <p className="mt-4 text-xs text-muted-foreground max-w-[280px]">
                        Share a prompt link to get your first reply.
                    </p>
                </div>
            </div>
        );
    }

    return (
        <div className="flex flex-col h-full">
            <PanelHeader
                title="Relationships"
                search={{
                    value: query,
                    onChange: setQuery,
                    placeholder: 'Search people…',
                    ariaLabel: 'Search people',
                }}
            />

            <ListControls
                sort={{
                    id: 'people-sort-select',
                    label: 'Sort',
                    value: sortBy,
                    onChange: (v) => setSortBy(v as PeopleSortKey),
                    options: PEOPLE_SORT_OPTIONS,
                }}
            />

            <div ref={scrollRef} className="flex-1 overflow-y-auto">
                {sorted.length === 0 ? (
                    <div className="h-full flex items-center justify-center p-6">
                        <EmptyState
                            icon={Search}
                            title={query ? 'No matches' : 'No contacts yet'}
                            description={query ? 'Try a different search term.' : 'People who interact with you will appear here.'}
                        />
                    </div>
                ) : (
                    <div>
                        {sorted.map((replier) => (
                            <PersonListItem
                                key={replier.profile.handle || replier.profile.id}
                                replier={replier}
                                isSelected={selectedPersonId === (replier.profile.handle || replier.profile.id)}
                                onSelect={onSelectPerson}
                            />
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}

interface PersonListItemProps {
    replier: EnrichedReplier;
    isSelected: boolean;
    onSelect: (replier: EnrichedReplier) => void;
}

const PersonListItem = memo(function PersonListItem({
    replier,
    isSelected,
    onSelect,
}: PersonListItemProps) {
    const isLiteUser = !replier.profile.handle;

    return (
        <DashboardListRow
            isSelected={isSelected}
            onSelect={() => onSelect(replier)}
            title={personLabel(replier)}
            metaLine={
                <span className="flex items-center gap-3">
                    {isLiteUser && replier.phoneNumber && (
                        <>
                            <span className="inline-flex items-center gap-1">
                                <Phone className="h-3 w-3" />
                                {replier.phoneNumber}
                            </span>
                            <span aria-hidden="true">·</span>
                        </>
                    )}
                    <span>
                        {replier.totalReplies} {replier.totalReplies === 1 ? 'reply' : 'replies'}
                    </span>
                </span>
            }
            rightSlot={
                <ChevronRight className="h-4 w-4 text-muted-foreground/50 group-hover:text-muted-foreground transition-colors" />
            }
        />
    );
}, (prev, next) => {
    return (
        prev.isSelected === next.isSelected &&
        prev.replier.profile.id === next.replier.profile.id &&
        prev.replier.totalReplies === next.replier.totalReplies &&
        prev.replier.lastReplyDate === next.replier.lastReplyDate &&
        // Part of the rendered title — omitting it makes a rename in the
        // detail pane invisible in the list until something else invalidates.
        prev.replier.viewerDisplayName === next.replier.viewerDisplayName
    );
});
