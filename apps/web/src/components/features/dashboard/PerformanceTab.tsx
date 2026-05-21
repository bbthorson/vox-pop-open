'use client';

import React, { useEffect, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { PromptView } from 'shared/types';
import { WorkspaceLayout } from '@/components/layout/WorkspaceLayout';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { useUrlSyncedSelection } from '@/hooks/use-url-synced-selection';
import { PerformanceListPanel } from './panels/PerformanceListPanel';
import { PerformanceDetailPanel } from './panels/PerformanceDetailPanel';

interface PerformanceTabProps {
    initialPrompts: PromptView[];
    activePromptId?: string | null;
}

/**
 * Performance tab — per-prompt analytics + management.
 *
 * **Ungated during pre-beta build-up.** Will move behind `tier === 'creator_pro'`
 * in the consolidated pre-beta gating pass — see [docs/feature-gates.md](../../../../../../docs/feature-gates.md).
 *
 * Data comes from `initialPrompts` (server-prefetched via the same chain
 * that feeds the Replies / Prompts tabs); a `useDashboardData()` subscription
 * keeps the UI live across archive/activate mutations from the detail pane.
 */
export function PerformanceTab({ initialPrompts, activePromptId: initialPromptId }: PerformanceTabProps) {
    const queryClient = useQueryClient();

    // Prime the shared `['prompts', '']` React Query cache with the
    // server-rendered list on first mount so `useDashboardData()` reads it
    // synchronously (no loading flash) while still being subscribed to
    // cache invalidations from archive/activate mutations downstream. Only
    // primes when the cache is empty — avoids stomping over fresh data the
    // hook may have fetched on a prior tab visit.
    useEffect(() => {
        const existing = queryClient.getQueryData(['prompts', '']);
        if (!existing) {
            // Cache shape matches `useDashboardData`'s `useInfiniteQuery`
            // queryFn return — `{ items, nextCursor }` post envelope-Phase-3.
            queryClient.setQueryData(['prompts', ''], {
                pages: [{ items: initialPrompts, nextCursor: null }],
                pageParams: [undefined],
            });
        }
    }, [queryClient, initialPrompts]);

    const { allPrompts } = useDashboardData({});
    const prompts = allPrompts.length > 0 ? allPrompts : initialPrompts;

    const [selectedPromptId, setSelectedPromptId] = useUrlSyncedSelection('promptId', initialPromptId ?? null);

    const selectedPrompt = useMemo(
        () => prompts.find(p => p.record.id === selectedPromptId) ?? null,
        [prompts, selectedPromptId],
    );

    const handleSelectPrompt = (promptId: string) => setSelectedPromptId(promptId);
    const handleClearSelection = () => setSelectedPromptId(null);

    return (
        <WorkspaceLayout
            activeMobilePane={selectedPrompt ? 'detail' : 'list'}
            onEscape={selectedPrompt ? handleClearSelection : undefined}
            listPane={
                <PerformanceListPanel
                    prompts={prompts}
                    selectedPromptId={selectedPromptId}
                    onSelectPrompt={handleSelectPrompt}
                />
            }
            detailPane={
                <PerformanceDetailPanel
                    prompt={selectedPrompt}
                    onBack={handleClearSelection}
                />
            }
        />
    );
}
