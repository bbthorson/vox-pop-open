'use client';

import React, { memo, useState, useMemo } from 'react';
import { UserCircle, ChevronRight, Phone, Search } from 'lucide-react';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { PanelSearchFilter } from '@/components/layout/PanelSearchFilter';
import { DashboardListRow } from '@/components/layout/DashboardListRow';
import type { EnrichedReplier } from 'shared/types/views';

interface PeopleListPanelProps {
    /** Ref to the scroll container — lets the parent reset scroll to top. */
    scrollRef?: React.Ref<HTMLDivElement>;
    enrichedRepliers: EnrichedReplier[];
    selectedPersonId?: string;
    onSelectPerson: (replier: EnrichedReplier) => void;
}

type SortKey = 'recent' | 'replies' | 'name';

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
    { value: 'recent', label: 'Recent' },
    { value: 'replies', label: 'Most Active' },
    { value: 'name', label: 'Name' },
];

export function PeopleListPanel({ scrollRef, enrichedRepliers, selectedPersonId, onSelectPerson }: PeopleListPanelProps) {
    const [sortBy, setSortBy] = useState<SortKey>('recent');
    const [query, setQuery] = useState('');

    const sorted = useMemo(() => {
        const q = query.trim().toLowerCase();
        // Client-side filter against the in-memory list. Mirrors Performance's
        // pattern — the list is already fully loaded (people/list returns
        // the whole roster), so there's no win from a server-side query and
        // the filter is responsive even on slow networks. Searches against
        // handle and phone number; both are sometimes blank for lite users.
        const filtered = q
            ? enrichedRepliers.filter((r) =>
                  (r.profile.handle ?? '').toLowerCase().includes(q) ||
                  (r.phoneNumber ?? '').toLowerCase().includes(q),
              )
            : enrichedRepliers;
        return [...filtered].sort((a, b) => {
            switch (sortBy) {
                case 'replies':
                    return b.totalReplies - a.totalReplies;
                case 'name':
                    return (a.profile.handle || '').localeCompare(b.profile.handle || '');
                case 'recent':
                default:
                    return new Date(b.lastReplyDate).getTime() - new Date(a.lastReplyDate).getTime();
            }
        });
    }, [enrichedRepliers, sortBy, query]);

    if (enrichedRepliers.length === 0) {
        return (
            <div className="flex flex-col h-full">
                <PanelHeader title="People" />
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
            <PanelHeader title="People" />

            <PanelSearchFilter
                searchValue={query}
                onSearchChange={setQuery}
                searchPlaceholder="Search people…"
                searchAriaLabel="Search people"
                filterId="people-sort-select"
                filterLabel="Sort"
                filterValue={sortBy}
                onFilterChange={(v) => setSortBy(v as SortKey)}
                filterOptions={SORT_OPTIONS}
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
            title={replier.profile.handle || 'Anonymous'}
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
        prev.replier.lastReplyDate === next.replier.lastReplyDate
    );
});
