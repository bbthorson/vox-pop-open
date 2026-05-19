'use client';

import React, { useMemo } from 'react';
import dynamic from 'next/dynamic';
import { WorkspaceLayout } from '@/components/layout/WorkspaceLayout';
import { useUrlSyncedSelection } from '@/hooks/use-url-synced-selection';
import { PeopleListPanel } from './panels/PeopleListPanel';
import type { EnrichedReplier } from 'shared/types';
import { Skeleton } from '@/components/ui/skeleton';

const PersonDetailPanel = dynamic(
    () => import('./panels/PersonDetailPanel').then(m => m.PersonDetailPanel),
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
}

export function PeopleClient({ enrichedRepliers, initialPersonId }: PeopleClientProps) {
    const [selectedPersonId, setSelectedPersonId] = useUrlSyncedSelection('person', initialPersonId ?? null);

    const handleSelectPerson = (replier: EnrichedReplier) => {
        setSelectedPersonId(replier.profile.handle || replier.profile.id);
    };
    const handleClearPerson = () => setSelectedPersonId(null);

    const selectedPerson = useMemo(() =>
        enrichedRepliers.find(r => (r.profile.handle || r.profile.id) === selectedPersonId) || null,
        [enrichedRepliers, selectedPersonId]);

    return (
        <WorkspaceLayout
            activeMobilePane={selectedPerson ? 'detail' : 'list'}
            onEscape={selectedPerson ? handleClearPerson : undefined}
            listPane={
                <PeopleListPanel
                    enrichedRepliers={enrichedRepliers}
                    selectedPersonId={selectedPersonId || undefined}
                    onSelectPerson={handleSelectPerson}
                />
            }
            detailPane={
                <PersonDetailPanel
                    person={selectedPerson}
                    onBack={handleClearPerson}
                />
            }
        />
    );
}
