'use client';

import React, { memo, useState, useMemo } from 'react';
import { UserCircle, ChevronRight, Phone, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getInitials } from '@/lib/utils/get-initials';
import { EmptyState } from '@/components/ui/EmptyState';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Input } from '@/components/ui/input';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { PanelControls } from '@/components/layout/PanelControls';
import { DashboardListRow } from '@/components/layout/DashboardListRow';
import type { EnrichedReplier } from 'shared/types';

interface PeopleListPanelProps {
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

export function PeopleListPanel({ enrichedRepliers, selectedPersonId, onSelectPerson }: PeopleListPanelProps) {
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

            <PanelControls>
                <div className="relative flex-1">
                    <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                    <Input
                        placeholder="Search people…"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        className="pl-7 h-8"
                        aria-label="Search people"
                    />
                </div>
                <Select value={sortBy} onValueChange={(v) => setSortBy(v as SortKey)}>
                    <SelectTrigger className="h-8 w-40" aria-label="Sort by">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {SORT_OPTIONS.map(opt => (
                            <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </PanelControls>

            <div className="flex-1 overflow-y-auto">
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
    const displayName = replier.profile.handle || replier.phoneNumber || 'Anonymous';
    const initials = isLiteUser && replier.phoneNumber
        ? '#'
        : getInitials(displayName);

    return (
        <DashboardListRow
            isSelected={isSelected}
            onSelect={() => onSelect(replier)}
            leftSlot={
                <Avatar className="h-9 w-9">
                    <AvatarFallback className={cn(
                        "text-xs font-medium",
                        isLiteUser
                            ? "bg-muted text-muted-foreground"
                            : "bg-primary/10 text-primary"
                    )}>
                        {initials}
                    </AvatarFallback>
                </Avatar>
            }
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
