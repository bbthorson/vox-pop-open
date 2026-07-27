'use client';

import React from 'react';

import { PeoplePageClient } from './PeoplePageClient';
import { RepliesTab } from './RepliesTab';
import { PerformanceTab } from './PerformanceTab';
import type { PromptView } from 'shared/types/views';
import { useDashboardTab } from '@/contexts/DashboardTabContext';

import { OrgContextSwitcher } from './OrgContextSwitcher';

// Tab order in the UI is Prompts · Replies · Relationships (see navigation.ts);
// Replies is the default landing. `prompts` was formerly `performance` (it's a
// list of the user's prompts) and `relationships` was formerly `people`.
export type DashboardTab = 'prompts' | 'replies' | 'relationships';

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
    /**
     * The deep-linked prompt was just created (`?share=1`). Passed through to
     * the Prompts tab, which leads its detail pane with the share callout.
     */
    justPublished?: boolean;
    initialReplyId?: string;
    initialPersonId?: string;
    /** URL-passed status filter for the Replies tab (validated by page.tsx). */
    initialFeedStatus?: 'live' | 'archived' | 'all';
    /** URL-passed read-state filter for the Replies tab (validated by page.tsx). */
    initialFeedReadStatus?: 'all' | 'read' | 'unread';
    /** URL-passed search query (`?q=`) for the Replies tab. */
    initialSearchQuery?: string;
    currentOrgId?: string | null;
    orgOptions?: OrgOption[];
}

export function UnifiedDashboardClient({
    userId,
    initialPrompts,
    activePromptId,
    justPublished = false,
    initialReplyId,
    initialPersonId,
    initialFeedStatus,
    initialFeedReadStatus,
    initialSearchQuery,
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
                    initialSearchQuery={initialSearchQuery}
                    initialPrompts={initialPrompts}
                />
            </div>
            <div className={activeTab === 'prompts' ? 'h-full' : 'hidden'}>
                {/* Prompts tab — the user's prompts list (component still named
                    PerformanceTab; internal rename is a follow-up). */}
                <PerformanceTab
                    initialPrompts={initialPrompts}
                    activePromptId={activePromptId ?? null}
                    justPublished={justPublished}
                />
            </div>
            <div className={activeTab === 'relationships' ? 'h-full' : 'hidden'}>
                <PeoplePageClient
                    initialPersonId={initialPersonId}
                    currentOrgId={currentOrgId}
                />
            </div>
        </div>
    );
}
