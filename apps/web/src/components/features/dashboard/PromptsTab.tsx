'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import type { PromptView } from 'shared/types/views';
import { WorkspaceLayout } from '@/components/layout/WorkspaceLayout';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { useDashboardTab } from '@/contexts/DashboardTabContext';
import { useUrlSyncedSelection } from '@/hooks/use-url-synced-selection';
import { useUrlSyncedViewState } from '@/hooks/use-url-synced-view-state';
import {
    DEFAULT_PROMPT_SORT,
    DEFAULT_PROMPT_STATUS,
    promptSortFromParam,
    promptStatusFromParam,
    type PromptSortKey,
    type PromptStatusFilter,
} from 'shared/types/prompts';
import { DetailPaneSkeleton } from '@/components/layout/PaneSkeleton';
import { PromptListPanel } from './panels/PromptListPanel';

// Loaded on demand like the Inbox's and Relationships' detail panes, so none of
// the three is in the dashboard's initial bundle (`docs/ux-audit-2026-07.md`
// C12). The list pane stays static: it is what paints first.
const PromptDetailPanel = dynamic(
    () => import('./panels/PromptDetailPanel').then((m) => m.PromptDetailPanel),
    { loading: () => <DetailPaneSkeleton /> },
);

interface PromptsTabProps {
    initialPrompts: PromptView[];
    activePromptId?: string | null;
    /**
     * `activePromptId` was just created via `/prompts/new` (the URL carried
     * `?share=1`). Leads that prompt's detail pane with the share callout.
     */
    justPublished?: boolean;
    /**
     * List arrangement from the URL (`?promptSort=`, `?promptStatus=`,
     * `?promptQ=`), validated server-side in `page.tsx`.
     *
     * Tab-scoped param names rather than the bare `sort`/`q` the Inbox uses for
     * its own: all three tabs are mounted at once (hidden with CSS, so each
     * keeps its state across switches), so a shared `q` would mean typing in
     * this tab's search box also drove the Inbox's — which is a live network
     * call to `/replies/search`, not just a hidden re-render.
     */
    initialSort?: PromptSortKey;
    initialStatus?: PromptStatusFilter;
    initialQuery?: string;
}

/**
 * Prompts tab — per-prompt analytics + management.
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
export function PromptsTab({
    initialPrompts,
    activePromptId: initialPromptId,
    justPublished = false,
    initialSort,
    initialStatus,
    initialQuery,
}: PromptsTabProps) {
    const [selectedPromptId, setSelectedPromptId, resetPromptSelection] =
        useUrlSyncedSelection('promptId', initialPromptId ?? null);

    // Sort / status / search, mirrored to the URL so an arrangement survives a
    // refresh and can be linked to. Safe to derive from the URL without an
    // SSR-hydration hazard, unlike the Inbox's filters: all three act
    // client-side over the already-hydrated `['prompts', '']` cache entry, so
    // none of them is part of a query key.
    const [view, setView] = useUrlSyncedViewState({
        params: { sort: 'promptSort', status: 'promptStatus', query: 'promptQ' },
        initial: {
            sort: initialSort ?? DEFAULT_PROMPT_SORT,
            status: initialStatus ?? DEFAULT_PROMPT_STATUS,
            query: initialQuery ?? '',
        },
        defaults: { sort: DEFAULT_PROMPT_SORT, status: DEFAULT_PROMPT_STATUS, query: '' },
        parse: (sp) => ({
            sort: promptSortFromParam(sp.get('promptSort')),
            status: promptStatusFromParam(sp.get('promptStatus')),
            query: sp.get('promptQ') ?? '',
        }),
    });

    // Reset-to-list on bottom-nav tab tap, mirroring RepliesTab. `switchTab`
    // strips `?promptId=` from the URL, so without this the selection state and
    // the URL disagree — the detail pane would stay open on a URL that no longer
    // deep-links it. `resetPromptSelection` is the URL-silent setter, since
    // `switchTab` already did the URL half. The mount-skip guard is what keeps a
    // direct deep-link (`/?tab=prompts&promptId=xyz`) from being cleared on
    // first paint — including the post-publish landing that carries the share
    // callout.
    //
    // The tap also scrolls the list back to the top, as it does on the other
    // two tabs (`docs/ux-audit-2026-07.md` C3).
    const listScrollRef = useRef<HTMLDivElement>(null);
    const { resetNonce } = useDashboardTab();
    const seenNonceRef = useRef(resetNonce);
    useEffect(() => {
        if (resetNonce === seenNonceRef.current) return;
        seenNonceRef.current = resetNonce;
        resetPromptSelection();
        listScrollRef.current?.scrollTo({ top: 0 });
    }, [resetNonce, resetPromptSelection]);

    // Which prompt (if any) should lead with the post-publish share callout.
    // Bound to an ID rather than a bare boolean so navigating to a *different*
    // prompt drops the callout without needing an effect to chase the change.
    const [sharePromptId, setSharePromptId] = useState<string | null>(
        justPublished ? (initialPromptId ?? null) : null,
    );

    // `?share=1` is a one-shot signal, not durable view state: React holds it
    // from here on, so strip it from the URL. Without this, a refresh (or
    // copying the address bar to another device) would re-suggest sharing a
    // prompt that was published some time ago. `replaceState` — this is
    // cleanup of the entry the user already landed on, not a navigation.
    useEffect(() => {
        if (!justPublished || typeof window === 'undefined') return;
        const params = new URLSearchParams(window.location.search);
        if (!params.has('share')) return;
        params.delete('share');
        const qs = params.toString();
        window.history.replaceState(
            null,
            '',
            `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`,
        );
    }, [justPublished]);

    const dismissShareCallout = useCallback(() => setSharePromptId(null), []);

    // Selection is passed straight into the hook so the detail panel's reply
    // list is a THREAD read (`GET /prompts/:id/replies`) — complete and
    // server-paginated. The hook no-ops until a prompt is selected.
    const { allPrompts, activePrompt, isErrorPrompts, refetchPrompts, replies, isLoadingReplies } =
        useDashboardData({ activePromptId: selectedPromptId });
    const prompts = allPrompts.length > 0 ? allPrompts : initialPrompts;

    // Fall back to the hook's deep-link fetch (`GET /prompts/:id`, fired only
    // when the id isn't in the list) when the selected prompt isn't in the list
    // read. This tab used to drop that result on the floor — it derived the
    // selection from the list alone, so the request went out and the pane still
    // rendered "Select a prompt".
    //
    // Load-bearing for the post-publish landing: a just-created prompt can miss
    // the list read it races, and that's precisely when the detail pane has to
    // render — it's carrying the share callout.
    const selectedPrompt = useMemo(
        () => prompts.find(p => p.record.id === selectedPromptId) ?? activePrompt ?? null,
        [prompts, selectedPromptId, activePrompt],
    );

    const handleSelectPrompt = (promptId: string) => setSelectedPromptId(promptId);
    const handleClearSelection = () => setSelectedPromptId(null);

    return (
        <WorkspaceLayout
            activeMobilePane={selectedPrompt ? 'detail' : 'list'}
            onEscape={selectedPrompt ? handleClearSelection : undefined}
            listPane={
                <PromptListPanel
                    scrollRef={listScrollRef}
                    prompts={prompts}
                    selectedPromptId={selectedPromptId}
                    onSelectPrompt={handleSelectPrompt}
                    isError={isErrorPrompts}
                    onRetry={() => refetchPrompts()}
                    query={view.query}
                    onQueryChange={(query) => setView({ query })}
                    sortKey={view.sort}
                    onSortKeyChange={(sort) => setView({ sort })}
                    statusFilter={view.status}
                    onStatusFilterChange={(status) => setView({ status })}
                />
            }
            detailPane={
                <PromptDetailPanel
                    prompt={selectedPrompt}
                    replies={replies}
                    isLoadingReplies={isLoadingReplies}
                    onBack={handleClearSelection}
                    justPublished={!!selectedPromptId && selectedPromptId === sharePromptId}
                    onDismissJustPublished={dismissShareCallout}
                />
            }
        />
    );
}
