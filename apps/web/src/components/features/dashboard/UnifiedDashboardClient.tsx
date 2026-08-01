'use client';

import React from 'react';

import { PeoplePageClient } from './PeoplePageClient';
import { RepliesTab } from './RepliesTab';
import { PerformanceTab } from './PerformanceTab';
import type { PromptView } from 'shared/types/views';
import { useDashboardTab } from '@/contexts/DashboardTabContext';

import { OrgContextSwitcher } from './OrgContextSwitcher';

// Tab order in the UI is Prompts · Inbox · Relationships (see navigation.ts);
// Inbox is the default landing. Every tab has been renamed at least once:
// `prompts` was formerly `performance` (it's a list of the user's prompts),
// `relationships` was formerly `people`, and `inbox` was formerly `replies`.
// All the old values survive as aliases in `resolveTab` (AppLayout).
//
// `inbox` is the vocabulary apps/mobile already uses end to end (its tab, its
// `inbox_cache` table, `services/inbox.ts`, `use-inbox`), so this rename makes
// web adopt the name mobile shipped with rather than the other way round. The
// *entity* is still a reply — only the tab is an inbox — which is why the
// components below keep their `Reply*` names.
export type DashboardTab = 'prompts' | 'inbox' | 'relationships';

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
    /** URL-passed status filter for the Inbox tab (validated by page.tsx). */
    initialFeedStatus?: 'live' | 'archived' | 'all';
    /** URL-passed read-state filter for the Inbox tab (validated by page.tsx). */
    initialFeedReadStatus?: 'all' | 'read' | 'unread';
    /** URL-passed search query (`?q=`) for the Inbox tab. */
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
            <div className={activeTab === 'inbox' ? 'h-full' : 'hidden'}>
                {/* Inbox tab — the cross-prompt replies feed (component still
                    named RepliesTab; same follow-up as PerformanceTab below). */}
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
