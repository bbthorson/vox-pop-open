'use client';

import React, { useState, useMemo, useCallback, useEffect } from 'react';
import dynamic from 'next/dynamic';
import { ThreePaneLayout } from '@/components/layout/ThreePaneLayout';
import { PeopleListPanel } from './panels/PeopleListPanel';
import type { EnrichedReplier } from 'shared/types';
import { Skeleton } from '@/components/ui/skeleton';

const PersonSignalsPanel = dynamic(
    () => import('./panels/PersonSignalsPanel').then(m => m.PersonSignalsPanel),
    { loading: () => <PanelSkeleton /> }
);

const PersonProfilePanel = dynamic(
    () => import('./panels/PersonProfilePanel').then(m => m.PersonProfilePanel),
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
    const [selectedPersonId, setSelectedPersonId] = useState<string | null>(initialPersonId || null);

    const handleSelectPerson = useCallback((replier: EnrichedReplier) => {
        const personId = replier.profile.handle || replier.profile.id;
        setSelectedPersonId(personId);
        const params = new URLSearchParams(window.location.search);
        params.set('person', personId);
        window.history.pushState(null, '', `/dashboard?${params.toString()}`);
    }, []);

    const handleClearPerson = useCallback(() => {
        setSelectedPersonId(null);
        const params = new URLSearchParams(window.location.search);
        params.delete('person');
        const qs = params.toString();
        window.history.pushState(null, '', `/dashboard${qs ? `?${qs}` : ''}`);
    }, []);

    // Sync state from URL on browser back/forward
    useEffect(() => {
        const onPopState = () => {
            const params = new URLSearchParams(window.location.search);
            setSelectedPersonId(params.get('person'));
        };
        window.addEventListener('popstate', onPopState);
        return () => window.removeEventListener('popstate', onPopState);
    }, []);

    // Get selected person
    const selectedPerson = useMemo(() =>
        enrichedRepliers.find(r => (r.profile.handle || r.profile.id) === selectedPersonId) || null,
        [enrichedRepliers, selectedPersonId]);

    // Determine mobile active pane
    let activeMobilePane: 'left' | 'middle' | 'right' = 'left';
    if (selectedPersonId) {
        activeMobilePane = 'middle';
    }

    return (
        <ThreePaneLayout
            activeMobilePane={activeMobilePane}
            leftPane={
                <PeopleListPanel
                    enrichedRepliers={enrichedRepliers}
                    selectedPersonId={selectedPersonId || undefined}
                    onSelectPerson={handleSelectPerson}
                />
            }
            middlePane={
                <PersonSignalsPanel
                    person={selectedPerson}
                    personHandle={selectedPerson?.profile.handle || null}
                    onBack={handleClearPerson}
                />
            }
            rightPane={
                <PersonProfilePanel
                    person={selectedPerson}
                />
            }
        />
    );
}
