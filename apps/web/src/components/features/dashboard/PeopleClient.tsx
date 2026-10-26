'use client';

import React, { useEffect, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { WorkspaceLayout } from '@/components/layout/WorkspaceLayout';
import { useUrlSyncedSelection } from '@/hooks/use-url-synced-selection';
import { useUrlSyncedViewState } from '@/hooks/use-url-synced-view-state';
import { usePersonDrillIn, type PersonDrillIn } from '@/hooks/use-person-drill-in';
import { useDashboardTab } from '@/contexts/DashboardTabContext';
import { PeopleListPanel } from './panels/PeopleListPanel';
import {
    DEFAULT_PEOPLE_SORT,
    peopleSortFromParam,
    type PeopleSortKey,
} from 'shared/types/people';
import type { EnrichedReplier } from 'shared/types/views';
import { Skeleton } from '@vox-pop/ui/components/ui/skeleton';

const PersonDetailPanel = dynamic(
    () => import('./panels/PersonDetailPanel').then(m => m.PersonDetailPanel),
    { loading: () => <PanelSkeleton /> }
);
const PersonPromptsPanel = dynamic(
    () => import('./panels/PersonPrompts').then(m => m.PersonPromptsPanel),
    { loading: () => <PanelSkeleton /> }
);
const PersonPromptDetailPanel = dynamic(
    () => import('./panels/PersonPrompts').then(m => m.PersonPromptDetailPanel),
    { loading: () => <PanelSkeleton /> }
);

function PanelSkeleton() {
    return (
        <div className="h-full flex flex-col bg-background p-6 space-y-4">
            <div className="flex items-center gap-3">
                <Skeleton className="h-10 w-10 rounded-full" />
                <div className="space-y-1 flex-1">
                    <Skeleton className="h-5 w-32" />
                    <Skeleton className="h-3 w-20" />
                </div>
            </div>
            <Skeleton className="h-24 w-full rounded-xl" />
            <Skeleton className="h-24 w-full rounded-xl" />
        </div>
    );
}

interface PeopleClientProps {
    enrichedRepliers: EnrichedReplier[];
    initialPersonId?: string;
    /**
     * List arrangement from the URL (`?peopleSort=`, `?peopleQ=`), validated
     * server-side. Tab-scoped param names for the same reason the Prompts tab
     * uses its own: all three tabs are mounted at once, so a shared `q` would
     * drive the Inbox's search too.
     */
    initialSort?: PeopleSortKey;
    initialQuery?: string;
    /**
     * The drill-in into the selected person's own prompts (`?view=prompts`,
     * `?theirPromptId=`), parsed server-side so the first render matches the
     * URL. See `usePersonDrillIn`.
     */
    initialDrillIn?: PersonDrillIn;
}

export function PeopleClient({
    enrichedRepliers,
    initialPersonId,
    initialSort,
    initialQuery,
    initialDrillIn,
}: PeopleClientProps) {
    const [selectedPersonId, setSelectedPersonId, resetPersonSelection] = useUrlSyncedSelection('person', initialPersonId ?? null);
    const drillIn = usePersonDrillIn(initialDrillIn);
    const resetDrillIn = drillIn.resetSilently;

    // Sort + search, mirrored to the URL. Both act client-side over the
    // already-hydrated `['people-list', orgId]` entry, so neither is part of a
    // query key and there is no SSR-hydration hazard in deriving them from it.
    const [view, setView] = useUrlSyncedViewState({
        params: { sort: 'peopleSort', query: 'peopleQ' },
        initial: { sort: initialSort ?? DEFAULT_PEOPLE_SORT, query: initialQuery ?? '' },
        defaults: { sort: DEFAULT_PEOPLE_SORT, query: '' },
        parse: (sp) => ({
            sort: peopleSortFromParam(sp.get('peopleSort')),
            query: sp.get('peopleQ') ?? '',
        }),
    });

    const listScrollRef = useRef<HTMLDivElement>(null);

    // Reset-to-list on bottom-nav tab tap — see RepliesTab for the full
    // rationale (mount-skip guard preserves deep-linked `?person=` selections;
    // `switchTab` already stripped the param so we reset URL-silently).
    const { resetNonce } = useDashboardTab();
    const seenNonceRef = useRef(resetNonce);
    useEffect(() => {
        if (resetNonce === seenNonceRef.current) return;
        seenNonceRef.current = resetNonce;
        resetPersonSelection();
        resetDrillIn();
        listScrollRef.current?.scrollTo({ top: 0 });
    }, [resetNonce, resetPersonSelection, resetDrillIn]);

    const handleSelectPerson = (replier: EnrichedReplier) => {
        setSelectedPersonId(replier.profile.handle || replier.profile.id);
        // A different person starts at their profile. The new selection has
        // just pushed its own entry, so this clears that entry only and Back
        // still returns to wherever the previous person was drilled to.
        if (drillIn.view) drillIn.clearInPlace();
    };
    const handleClearPerson = () => setSelectedPersonId(null);

    const selectedPerson = useMemo(() =>
        enrichedRepliers.find(r => (r.profile.handle || r.profile.id) === selectedPersonId) || null,
        [enrichedRepliers, selectedPersonId]);

    // The drill-in only exists for someone with a public account. A hand-edited
    // `?view=prompts` on a handle-less contact falls back to their profile.
    const level = !selectedPerson || !selectedPerson.profile.handle || !drillIn.view
        ? 'person'
        : drillIn.theirPromptId ? 'prompt' : 'prompts';

    // Escape and the mobile swipe-back go up one level, like the Back buttons.
    const handleEscape = !selectedPerson ? undefined : level === 'person' ? handleClearPerson : drillIn.back;

    let detailPane: React.ReactNode;
    if (selectedPerson && level === 'prompt' && drillIn.theirPromptId) {
        detailPane = (
            <PersonPromptDetailPanel person={selectedPerson} promptId={drillIn.theirPromptId} onBack={drillIn.back} />
        );
    } else if (selectedPerson && level === 'prompts') {
        detailPane = (
            <PersonPromptsPanel person={selectedPerson} onOpenPrompt={drillIn.openPrompt} onBack={drillIn.back} />
        );
    } else {
        detailPane = (
            <PersonDetailPanel
                person={selectedPerson}
                onBack={handleClearPerson}
                onSeeAllPrompts={drillIn.openList}
                onOpenPrompt={drillIn.openPrompt}
            />
        );
    }

    return (
        <WorkspaceLayout
            activeMobilePane={selectedPerson ? 'detail' : 'list'}
            onEscape={handleEscape}
            listPane={
                <PeopleListPanel
                    scrollRef={listScrollRef}
                    enrichedRepliers={enrichedRepliers}
                    selectedPersonId={selectedPersonId || undefined}
                    onSelectPerson={handleSelectPerson}
                    sortBy={view.sort}
                    onSortByChange={(sort) => setView({ sort })}
                    query={view.query}
                    onQueryChange={(query) => setView({ query })}
                />
            }
            detailPane={detailPane}
        />
    );
}
