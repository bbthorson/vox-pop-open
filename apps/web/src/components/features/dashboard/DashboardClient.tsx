'use client';

import React, { useState, useEffect, useCallback, Suspense } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { ThreePaneLayout } from '@/components/layout/ThreePaneLayout';
import { ReplyListPanel } from './panels/ReplyListPanel';
import type { ReplyView, EnrichedReplier } from 'shared/types';
import { EmptyState } from '@/components/ui/EmptyState';
import { MessageSquare } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { TIMING } from '@/config/timing';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';

import { useDashboardData } from '@/hooks/use-dashboard-data';
import { useReplyStatusMutation } from '@/hooks/use-reply-status';
import { useBulkActions } from '@/hooks/use-bulk-actions';
import { useReplySearch } from '@/hooks/use-reply-search';

const ReplyDetailPanel = dynamic(
    () => import('./panels/ReplyDetailPanel').then(m => m.ReplyDetailPanel),
    { loading: () => <RightPaneSkeleton /> }
);

interface DashboardClientProps {
    leftPane: React.ReactNode;
    activePromptId?: string | null;
    initialReplyId?: string;
}

export function DashboardClient({ leftPane, activePromptId, initialReplyId }: DashboardClientProps) {
    const [showArchived, setShowArchived] = useState(false);
    const { activePrompt: prompt, replies } = useDashboardData({ activePromptId, showArchived });
    const router = useRouter();
    const queryClient = useQueryClient();
    const { authenticatedApi } = useAuth();
    const [selectedReplyId, setSelectedReplyId] = useState<string | null>(initialReplyId || null);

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

    // Prefetch the People tab data so switching tabs is instant
    useEffect(() => {
        queryClient.prefetchQuery({
            queryKey: ['people-list'],
            queryFn: () => authenticatedApi.get<{ enrichedRepliers: EnrichedReplier[] }>('/people/list'),
            staleTime: TIMING.STALE_TIME.PEOPLE_LIST,
        });
    }, [queryClient, authenticatedApi]);

    // Reset selected reply when prompt changes
    useEffect(() => {
        setSelectedReplyId(null);
    }, [prompt?.record.id]);

    // Exit multi-select and search when prompt changes
    useEffect(() => {
        exitMultiSelect();
        setIsSearchActive(false);
        setSearchQuery('');
    }, [prompt?.record.id, exitMultiSelect, setIsSearchActive, setSearchQuery]);

    const handleSelectReply = useCallback((reply: ReplyView) => {
        setSelectedReplyId(reply.record.id);
    }, []);

    const handleBackToDashboard = useCallback(() => {
        router.push('/dashboard/prompts');
    }, [router]);

    const handleClearSelection = useCallback(() => {
        setSelectedReplyId(null);
    }, []);

    const handleStatusChange = useCallback((replyId: string, status: 'live' | 'archived' | 'deleted') => {
        statusMutation.mutate({ replyId, status });
        // If deleting the selected reply, clear selection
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

    // Determine mobile active pane
    let activeMobilePane: 'left' | 'middle' | 'right' = 'left';
    if (selectedReplyId) {
        activeMobilePane = 'right';
    } else if (prompt) {
        activeMobilePane = 'middle';
    }

    return (
        <ThreePaneLayout
            activeMobilePane={activeMobilePane}
            leftPane={leftPane}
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
                {[1, 2, 3].map(i => (
                    <Skeleton key={i} className="h-24 w-full rounded-xl" />
                ))}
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
