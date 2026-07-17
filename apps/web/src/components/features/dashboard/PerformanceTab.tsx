'use client';

import React, { useMemo } from 'react';
import type { PromptView } from 'shared/types/views';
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
 * Data flows: `dashboard/page.tsx` seeds the shared `['prompts', '']` React
 * Query cache server-side (via `queryClient.setQueryData` + `<HydrationBoundary>`,
 * matching the People + Replies tabs' pattern). `useDashboardData()` reads
 * synchronously off the dehydrated state on first render — no `useEffect`
 * needed, no loading flash. `initialPrompts` is still passed in as a
 * belt-and-suspenders fallback for the (now unreachable in practice) case
 * where the hook reports empty.
 */
export function PerformanceTab({ initialPrompts, activePromptId: initialPromptId }: PerformanceTabProps) {
    const [selectedPromptId, setSelectedPromptId] = useUrlSyncedSelection('promptId', initialPromptId ?? null);

    // Selection is passed straight into the hook so the detail panel's reply
    // list is a THREAD read (`GET /prompts/:id/replies`) — complete and
    // server-paginated. The hook no-ops until a prompt is selected.
    const { allPrompts, isErrorPrompts, refetchPrompts, replies, isLoadingReplies } = useDashboardData({
        activePromptId: selectedPromptId,
    });
    const prompts = allPrompts.length > 0 ? allPrompts : initialPrompts;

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
                    isError={isErrorPrompts}
                    onRetry={() => refetchPrompts()}
                />
            }
            detailPane={
                <PerformanceDetailPanel
                    prompt={selectedPrompt}
                    replies={replies}
                    isLoadingReplies={isLoadingReplies}
                    onBack={handleClearSelection}
                />
            }
        />
    );
}
