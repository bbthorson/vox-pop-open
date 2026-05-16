'use client';

import React, { useState, useEffect, useCallback, Suspense } from 'react';
import dynamic from 'next/dynamic';

import { ThreePaneLayout } from '@/components/layout/ThreePaneLayout';
import { ReplyListPanel } from './panels/ReplyListPanel';
import { PeoplePageClient } from './PeoplePageClient';
import { RecentPromptsListClient } from './RecentPromptsListClient';
import { RepliesTab } from './RepliesTab';
import { PerformanceTab } from './PerformanceTab';
import type { ReplyView, PromptView } from 'shared/types';
import { EmptyState } from '@/components/ui/EmptyState';
import { MessageSquare } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { useDashboardTab } from '@/contexts/DashboardTabContext';

import { OrgContextSwitcher } from './OrgContextSwitcher';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { useReplyStatusMutation } from '@/hooks/use-reply-status';
import { useBulkActions } from '@/hooks/use-bulk-actions';
import { useReplySearch } from '@/hooks/use-reply-search';

const ReplyDetailPanel = dynamic(
    () => import('./panels/ReplyDetailPanel').then(m => m.ReplyDetailPanel),
    { loading: () => <RightPaneSkeleton /> }
);

export type DashboardTab = 'prompts' | 'people' | 'replies' | 'performance';

interface OrgOption {
    id: string;
    name: string;
    slug: string;
    role: string;
}

interface UnifiedDashboardClientProps {
    userId: string;
    initialPrompts: PromptView[];
    activePromptId?: string | null;
    initialReplyId?: string;
    initialPersonId?: string;
    /** URL-passed status filter for the Replies tab (validated by page.tsx). */
    initialFeedStatus?: 'live' | 'archived' | 'all';
    /** URL-passed read-state filter for the Replies tab (validated by page.tsx). */
    initialFeedReadStatus?: 'all' | 'read' | 'unread';
    currentOrgId?: string | null;
    orgOptions?: OrgOption[];
}

export function UnifiedDashboardClient({
    userId,
    initialPrompts,
    activePromptId,
    initialReplyId,
    initialPersonId,
    initialFeedStatus,
    initialFeedReadStatus,
    currentOrgId = null,
    orgOptions = [],
}: UnifiedDashboardClientProps) {
    // Tab state is managed by AppLayout via DashboardTabContext
    const { activeTab } = useDashboardTab();

    // Render both tabs always, hide inactive with CSS.
    // This preserves Firestore onSnapshot listeners and local state across switches.
    return (
        <div className="h-full">
            {/* Org context switcher — only visible when user has 2+ orgs */}
            {orgOptions.length >= 2 && (
                <div className="px-4 py-2 border-b border-border/50">
                    <OrgContextSwitcher currentOrgId={currentOrgId ?? null} orgs={orgOptions} />
                </div>
            )}
            <div className={activeTab === 'prompts' ? 'h-full' : 'hidden'}>
                <PromptsTab
                    userId={userId}
                    initialPrompts={initialPrompts}
                    activePromptId={activePromptId}
                    initialReplyId={initialReplyId}
                />
            </div>
            <div className={activeTab === 'replies' ? 'h-full' : 'hidden'}>
                <RepliesTab
                    initialReplyId={initialReplyId}
                    initialPromptId={activePromptId ?? null}
                    initialStatus={initialFeedStatus}
                    initialReadStatus={initialFeedReadStatus}
                    initialPrompts={initialPrompts}
                />
            </div>
            <div className={activeTab === 'performance' ? 'h-full' : 'hidden'}>
                <PerformanceTab
                    initialPrompts={initialPrompts}
                    activePromptId={activePromptId ?? null}
                />
            </div>
            <div className={activeTab === 'people' ? 'h-full' : 'hidden'}>
                <PeoplePageClient initialPersonId={initialPersonId} />
            </div>
        </div>
    );
}

// --- Prompts Tab (extracted from old DashboardClient) ---

interface PromptsTabProps {
    userId: string;
    initialPrompts: PromptView[];
    activePromptId?: string | null;
    initialReplyId?: string;
}

function PromptsTab({ userId, initialPrompts, activePromptId: initialPromptId, initialReplyId }: PromptsTabProps) {
    const [showArchived, setShowArchived] = useState(false);

    // Client-managed navigation state (initialized from server-rendered props).
    // This avoids full Next.js server re-renders on every prompt/reply selection.
    const [activePromptId, setActivePromptId] = useState<string | null>(initialPromptId || null);
    const [selectedReplyId, setSelectedReplyId] = useState<string | null>(initialReplyId || null);

    const { activePrompt: prompt, replies } = useDashboardData({ activePromptId, showArchived });

    // Reply status mutation
    const statusMutation = useReplyStatusMutation({ activePromptId });

    // Bulk actions
    const {
        selectedIds,
        isMultiSelectMode,
        toggleSelect,
        selectAll,
        deselectAll,
        enterMultiSelect,
        exitMultiSelect,
        executeBulkAction,
        isBulkActionPending,
    } = useBulkActions();

    // Search
    const {
        searchQuery,
        setSearchQuery,
        isSearchActive,
        setIsSearchActive,
        searchResults,
        isSearching,
    } = useReplySearch();

    // Exit multi-select and search when prompt changes
    useEffect(() => {
        exitMultiSelect();
        setIsSearchActive(false);
        setSearchQuery('');
    }, [activePromptId, exitMultiSelect, setIsSearchActive, setSearchQuery]);

    // Helper: build dashboard URL preserving the tab param
    const buildDashboardUrl = useCallback((params?: Record<string, string>) => {
        const url = new URLSearchParams(window.location.search);
        // Clear navigation params, keep tab
        url.delete('promptId');
        url.delete('replyId');
        url.delete('person');
        if (params) {
            for (const [k, v] of Object.entries(params)) url.set(k, v);
        }
        const qs = url.toString();
        return `/dashboard${qs ? `?${qs}` : ''}`;
    }, []);

    const handleSelectPrompt = useCallback((promptId: string) => {
        setActivePromptId(promptId);
        setSelectedReplyId(null);
        window.history.pushState(null, '', buildDashboardUrl({ promptId }));
    }, [buildDashboardUrl]);

    const handleSelectReply = useCallback((reply: ReplyView) => {
        setSelectedReplyId(reply.record.id);
        const params: Record<string, string> = { replyId: reply.record.id };
        if (activePromptId) params.promptId = activePromptId;
        window.history.pushState(null, '', buildDashboardUrl(params));
    }, [activePromptId, buildDashboardUrl]);

    const handleBackToDashboard = useCallback(() => {
        setActivePromptId(null);
        setSelectedReplyId(null);
        window.history.pushState(null, '', buildDashboardUrl());
    }, [buildDashboardUrl]);

    const handleClearSelection = useCallback(() => {
        setSelectedReplyId(null);
        const params: Record<string, string> = {};
        if (activePromptId) params.promptId = activePromptId;
        window.history.pushState(null, '', buildDashboardUrl(params));
    }, [activePromptId, buildDashboardUrl]);

    // Sync state from URL on browser back/forward
    useEffect(() => {
        const onPopState = () => {
            const params = new URLSearchParams(window.location.search);
            setActivePromptId(params.get('promptId'));
            setSelectedReplyId(params.get('replyId'));
        };
        window.addEventListener('popstate', onPopState);
        return () => window.removeEventListener('popstate', onPopState);
    }, []);

    const handleStatusChange = useCallback((replyId: string, status: 'live' | 'archived' | 'deleted') => {
        statusMutation.mutate({ replyId, status });
        if (status === 'deleted' && selectedReplyId === replyId) {
            setSelectedReplyId(null);
        }
    }, [statusMutation, selectedReplyId]);

    const handleToggleArchived = useCallback(() => {
        setShowArchived(prev => !prev);
    }, []);

    const handleToggleSearch = useCallback(() => {
        setIsSearchActive(prev => {
            if (prev) {
                setSearchQuery('');
            }
            return !prev;
        });
    }, [setIsSearchActive, setSearchQuery]);

    const handleSelectAll = useCallback(() => {
        selectAll(replies.map(r => r.record.id));
    }, [selectAll, replies]);

    const selectedReply = replies.find(r => r.record.id === selectedReplyId) || null;

    let activeMobilePane: 'left' | 'middle' | 'right' = 'left';
    if (selectedReplyId) {
        activeMobilePane = 'right';
    } else if (prompt) {
        activeMobilePane = 'middle';
    }

    return (
        <ThreePaneLayout
            activeMobilePane={activeMobilePane}
            leftPane={
                <div className="h-full flex flex-col">
                    <RecentPromptsListClient
                        userId={userId}
                        selectedPromptId={activePromptId || undefined}
                        initialPrompts={initialPrompts}
                        onSelectPrompt={handleSelectPrompt}
                    />
                </div>
            }
            middlePane={
                <Suspense fallback={<MiddlePaneSkeleton />}>
                    {prompt ? (
                        <ReplyListPanel
                            prompt={prompt}
                            replies={replies}
                            selectedReplyId={selectedReplyId || undefined}
                            onSelectReply={handleSelectReply}
                            onBack={handleBackToDashboard}
                            showArchived={showArchived}
                            onToggleArchived={handleToggleArchived}
                            onStatusChange={handleStatusChange}
                            // Bulk actions
                            isMultiSelectMode={isMultiSelectMode}
                            selectedIds={selectedIds}
                            onToggleCheck={toggleSelect}
                            onEnterMultiSelect={enterMultiSelect}
                            onExitMultiSelect={exitMultiSelect}
                            onSelectAll={handleSelectAll}
                            onDeselectAll={deselectAll}
                            onBulkMarkRead={() => executeBulkAction('markRead')}
                            onBulkArchive={() => executeBulkAction('archive')}
                            onBulkDelete={() => executeBulkAction('delete')}
                            isBulkActionPending={isBulkActionPending}
                            // Search
                            searchQuery={searchQuery}
                            onSearchQueryChange={setSearchQuery}
                            isSearchActive={isSearchActive}
                            onToggleSearch={handleToggleSearch}
                            searchResults={searchResults}
                            isSearching={isSearching}
                        />
                    ) : (
                        <div className="flex h-full items-center justify-center p-8 bg-background">
                            <EmptyState
                                icon={MessageSquare}
                                title="Select a Prompt"
                                description="Choose a prompt from the left to view replies."
                            />
                        </div>
                    )}
                </Suspense>
            }
            rightPane={
                <Suspense fallback={<RightPaneSkeleton />}>
                    <ReplyDetailPanel
                        reply={selectedReply}
                        onBack={handleClearSelection}
                        onStatusChange={handleStatusChange}
                    />
                </Suspense>
            }
        />
    );
}

// --- Skeletons ---

function MiddlePaneSkeleton() {
    return (
        <div className="h-full flex flex-col bg-background">
            <div className="h-16 px-4 border-b border-border flex items-center gap-3">
                <Skeleton className="h-10 w-10 rounded-full" />
                <div className="space-y-1">
                    <Skeleton className="h-5 w-32" />
                    <Skeleton className="h-3 w-20" />
                </div>
            </div>
            <div className="p-4 space-y-4">
                <Skeleton className="h-20 w-full rounded-xl" />
                <Skeleton className="h-16 w-full rounded-xl opacity-60" />
            </div>
        </div>
    );
}

function RightPaneSkeleton() {
    return (
        <div className="h-full flex flex-col bg-background p-6 space-y-6">
            <div className="flex items-center gap-3">
                <Skeleton className="h-12 w-12 rounded-full" />
                <div className="space-y-2 flex-1">
                    <Skeleton className="h-5 w-32" />
                    <Skeleton className="h-4 w-48" />
                </div>
            </div>
            <Skeleton className="h-32 w-full rounded-xl" />
            <div className="space-y-2">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-2/3" />
            </div>
        </div>
    );
}
