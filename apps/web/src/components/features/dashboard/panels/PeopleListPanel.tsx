'use client';

import React, { memo, useState, useMemo } from 'react';
import { Users, ChevronRight, Phone, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getInitials } from '@/lib/utils/get-initials';
import { EmptyState } from '@/components/ui/EmptyState';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Input } from '@/components/ui/input';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { PanelControls } from '@/components/layout/PanelControls';
import type { EnrichedReplier } from 'shared/types';

interface PeopleListPanelProps {
    enrichedRepliers: EnrichedReplier[];
    selectedPersonId?: string;
    onSelectPerson: (replier: EnrichedReplier) => void;
}

type SortKey = 'recent' | 'replies' | 'name';

export function PeopleListPanel({ enrichedRepliers, selectedPersonId, onSelectPerson }: PeopleListPanelProps) {
    const [sortBy, setSortBy] = useState<SortKey>('recent');

    const sorted = useMemo(() => {
        return [...enrichedRepliers].sort((a, b) => {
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
    }, [enrichedRepliers, sortBy]);

    if (enrichedRepliers.length === 0) {
        return (
            <div className="flex flex-col h-full">
                <PanelHeader title="People" />
                <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
                    <EmptyState
                        icon={Users}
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

    const sortOptions: { key: SortKey; label: string }[] = [
        { key: 'recent', label: 'Recent' },
        { key: 'replies', label: 'Most Active' },
        { key: 'name', label: 'Name' },
    ];

    return (
        <div className="flex flex-col h-full">
            <PanelHeader title="People" right={
                <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1">
                        {sortOptions.map((opt) => (
                            <button
                                key={opt.key}
                                type="button"
                                onClick={() => setSortBy(opt.key)}
                                className={cn(
                                    "px-2 py-0.5 rounded text-xs font-medium transition-colors",
                                    sortBy === opt.key
                                        ? "bg-primary text-primary-foreground"
                                        : "text-muted-foreground hover:bg-accent hover:text-foreground"
                                )}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>
                </div>
            } />

            <PanelControls>
                <div className="relative flex-1">
                    <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                    <Input
                        placeholder="Search people…"
                        disabled
                        className="pl-7 h-8"
                        aria-label="Search people"
                    />
                </div>
            </PanelControls>

            <div className="flex-1 overflow-y-auto">
                {sorted.length === 0 ? (
                    <div className="p-4 text-center text-sm text-muted-foreground">
                        No contacts found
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
        <button
            type="button"
            onClick={() => onSelect(replier)}
            className={cn(
                "w-full text-left px-3 py-3 transition-all duration-150 border-b border-border/50 flex items-center gap-3 group",
                isSelected
                    ? "bg-accent/50"
                    : "hover:bg-accent/30"
            )}
        >
            <Avatar className="h-9 w-9 flex-shrink-0">
                <AvatarFallback className={cn(
                    "text-xs font-medium",
                    isLiteUser
                        ? "bg-muted text-muted-foreground"
                        : "bg-primary/10 text-primary"
                )}>
                    {initials}
                </AvatarFallback>
            </Avatar>

            <div className="flex-1 min-w-0">
                <h3 className={cn(
                    "font-medium text-sm line-clamp-1",
                    isSelected ? "text-foreground" : "text-foreground/90"
                )}>
                    {replier.profile.handle || 'Anonymous'}
                </h3>
                {isLiteUser && replier.phoneNumber && (
                    <p className="text-xs text-muted-foreground flex items-center gap-1">
                        <Phone className="h-3 w-3" />
                        {replier.phoneNumber}
                    </p>
                )}
                <p className="text-xs text-muted-foreground">
                    {replier.totalReplies} {replier.totalReplies === 1 ? 'reply' : 'replies'}
                </p>
            </div>

            <ChevronRight className="h-4 w-4 text-muted-foreground/50 flex-shrink-0 group-hover:text-muted-foreground transition-colors" />
        </button>
    );
}, (prev, next) => {
    return (
        prev.isSelected === next.isSelected &&
        prev.replier.profile.id === next.replier.profile.id &&
        prev.replier.totalReplies === next.replier.totalReplies &&
        prev.replier.lastReplyDate === next.replier.lastReplyDate
    );
});
