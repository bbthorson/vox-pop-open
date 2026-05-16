'use client';

import React, { useState, useCallback, useEffect, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { PromptView } from 'shared/types';
import { WorkspaceLayout } from '@/components/layout/WorkspaceLayout';
import { useDashboardData } from '@/hooks/use-dashboard-data';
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
            queryClient.setQueryData(['prompts', ''], {
                pages: [{ data: initialPrompts, nextCursor: null }],
                pageParams: [undefined],
            });
        }
    }, [queryClient, initialPrompts]);

    const { allPrompts } = useDashboardData({});
    const prompts = allPrompts.length > 0 ? allPrompts : initialPrompts;

    const [selectedPromptId, setSelectedPromptId] = useState<string | null>(initialPromptId ?? null);

    const selectedPrompt = useMemo(
        () => prompts.find(p => p.record.id === selectedPromptId) ?? null,
        [prompts, selectedPromptId],
    );

    const buildUrl = useCallback((params?: Record<string, string>) => {
        const url = new URLSearchParams(window.location.search);
        url.set('tab', 'performance');
        url.delete('promptId');
        if (params) {
            for (const [k, v] of Object.entries(params)) url.set(k, v);
        }
        return `/dashboard?${url.toString()}`;
    }, []);

    const handleSelectPrompt = useCallback((promptId: string) => {
        setSelectedPromptId(promptId);
        window.history.pushState(null, '', buildUrl({ promptId }));
    }, [buildUrl]);

    const handleClearSelection = useCallback(() => {
        setSelectedPromptId(null);
        window.history.pushState(null, '', buildUrl());
    }, [buildUrl]);

    // Browser back/forward syncs promptId state.
    useEffect(() => {
        const onPopState = () => {
            const params = new URLSearchParams(window.location.search);
            setSelectedPromptId(params.get('promptId'));
        };
        window.addEventListener('popstate', onPopState);
        return () => window.removeEventListener('popstate', onPopState);
    }, []);

    return (
        <WorkspaceLayout
            activeMobilePane={selectedPrompt ? 'detail' : 'list'}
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
