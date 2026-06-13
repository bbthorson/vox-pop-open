'use client';

import React from 'react';

import { PeoplePageClient } from './PeoplePageClient';
import { RepliesTab } from './RepliesTab';
import { PerformanceTab } from './PerformanceTab';
import type { PromptView } from 'shared/types/views';
import { useDashboardTab } from '@/contexts/DashboardTabContext';

import { OrgContextSwitcher } from './OrgContextSwitcher';

export type DashboardTab = 'people' | 'replies' | 'performance';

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
    // Tab state is managed by AppLayout via DashboardTabContext.
    const { activeTab } = useDashboardTab();

    // `userId` is still required by the page-level prefetch chain (passed
    // through `initialPrompts`); accepted here for prop-shape stability and
    // future per-tab consumers.
    void userId;

    // Render all tabs always, hide inactive with CSS so each tab preserves
    // its in-progress state (selected reply, scroll position, filter chips)
    // across switches.
    return (
        <div className="h-full">
            {/* Org context switcher — only visible when user has 2+ orgs */}
            {orgOptions.length >= 2 && (
                <div className="px-4 py-2 border-b border-border/50">
                    <OrgContextSwitcher currentOrgId={currentOrgId ?? null} orgs={orgOptions} />
                </div>
            )}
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
                <PeoplePageClient
                    initialPersonId={initialPersonId}
                    currentOrgId={currentOrgId}
                />
            </div>
        </div>
    );
}
