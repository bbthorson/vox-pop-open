'use client';

import React, { memo, useState, useMemo } from 'react';
import { UserCircle, ChevronRight, Phone, Search } from 'lucide-react';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { PanelFilter } from '@/components/layout/PanelFilter';
import { PanelSearch } from '@/components/layout/PanelSearch';
import { PEOPLE_SORT_OPTIONS, type PeopleSortKey } from '@/config/dashboard-controls';
import { DashboardListRow } from '@/components/layout/DashboardListRow';
import { personLabel, personLabelOrEmpty } from '@/lib/person-label';
import { comparePeopleBy, matchesPersonQuery, RELATIONSHIPS_TAB_LABEL } from 'shared/types/people';
import type { EnrichedReplier } from 'shared/types/views';
import { maskPhoneNumber } from 'shared/utils/phone-mask';

interface PeopleListPanelProps {
    /** Ref to the scroll container — lets the parent reset scroll to top. */
    scrollRef?: React.Ref<HTMLDivElement>;
    enrichedRepliers: EnrichedReplier[];
    selectedPersonId?: string;
    onSelectPerson: (replier: EnrichedReplier) => void;
    /**
     * View state, owned by `PeopleClient` so it can mirror to the URL — the
     * same lift the Prompts list got, for the same reason: a sort held in this
     * component's own `useState` did not survive a refresh and could not be
     * linked to, while the Inbox two tabs over had persisted its filters all
     * along.
     */
    sortBy: PeopleSortKey;
    onSortByChange: (sortBy: PeopleSortKey) => void;
    query: string;
    onQueryChange: (query: string) => void;
}

export function PeopleListPanel({
    scrollRef,
    enrichedRepliers,
    selectedPersonId,
    onSelectPerson,
    sortBy,
    onSortByChange,
    query,
    onQueryChange,
}: PeopleListPanelProps) {
    // Owned here, not inside PanelSearch, so the title and the sort picker can
    // be genuinely unmounted while search is open — see PanelSearch's note.
    // Seeded open when the tab was deep-linked with a query already applied,
    // matching the other two list panels.
    const [searchOpen, setSearchOpen] = useState(() => query.length > 0);

    const sorted = useMemo(() => {
        // Client-side filter against the in-memory list. Mirrors Prompts'
        // pattern — the list is already fully loaded (`GET /people` returns
        // the whole roster), so there's no win from a server-side query and
        // the filter is responsive even on slow networks.
        //
        // The match rule and the comparator both live in
        // `@vox-pop/shared/types/people`, alongside `personLabel`: they sort and
        // search *by the rendered label*, so all three have to agree, and
        // apps/mobile renders the same list from the same endpoint.
        const filtered = enrichedRepliers.filter((r) =>
            matchesPersonQuery(query, {
                label: personLabelOrEmpty(r),
                phoneNumber: r.phoneNumber,
            }),
        );
        return [...filtered].sort((a, b) =>
            comparePeopleBy(
                sortBy,
                { label: personLabelOrEmpty(a), totalReplies: a.totalReplies, lastReplyDate: a.lastReplyDate },
                { label: personLabelOrEmpty(b), totalReplies: b.totalReplies, lastReplyDate: b.lastReplyDate },
            ),
        );
    }, [enrichedRepliers, sortBy, query]);

    if (enrichedRepliers.length === 0) {
        return (
            <div className="flex flex-col h-full">
                <PanelHeader title={RELATIONSHIPS_TAB_LABEL} headingLevel="h1" />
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
                title={searchOpen ? undefined : RELATIONSHIPS_TAB_LABEL}
                headingLevel="h1"
                left={
                    <PanelSearch
                        open={searchOpen}
                        onOpenChange={setSearchOpen}
                        value={query}
                        onChange={onQueryChange}
                        label={`Search ${RELATIONSHIPS_TAB_LABEL.toLowerCase()}`}
                    />
                }
                right={
                    searchOpen ? undefined : (
                        <PanelFilter
                            control={{
                                id: 'people-sort-select',
                                label: 'Sort',
                                value: sortBy,
                                onChange: (v) => onSortByChange(v as PeopleSortKey),
                                options: PEOPLE_SORT_OPTIONS,
                            }}
                        />
                    )
                }
            />

            <div ref={scrollRef} className="flex-1 overflow-y-auto">
                {sorted.length === 0 ? (
                    <div className="h-full flex items-center justify-center p-6">
                        <EmptyState
                            icon={Search}
                            title={query ? 'No matches' : 'No contacts yet'}
                            description={query ? 'Try a different search term.' : 'Everyone who replies to a prompt appears here as a contact.'}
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
                    {replier.profile.bluesky && (
                        <>
                            <span className="truncate" data-testid="person-atproto-handle">
                                @{replier.profile.bluesky.handle}
                            </span>
                            <span aria-hidden="true">·</span>
                        </>
                    )}
                    {isLiteUser && replier.phoneNumber && (
                        <>
                            <span className="inline-flex items-center gap-1">
                                <Phone className="h-3 w-3" />
                                {maskPhoneNumber(replier.phoneNumber)}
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
        prev.replier.viewerDisplayName === next.replier.viewerDisplayName &&
        prev.replier.profile.bluesky?.handle === next.replier.profile.bluesky?.handle
    );
});
