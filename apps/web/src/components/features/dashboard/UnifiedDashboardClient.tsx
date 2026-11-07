'use client';

import React from 'react';

import { PeoplePageClient } from './PeoplePageClient';
import { RepliesTab } from './RepliesTab';
import { PromptsTab } from './PromptsTab';
import type { PeopleSortKey } from 'shared/types/people';
import type { PromptSortKey, PromptStatusFilter } from 'shared/types/prompts';
import type { PromptView } from 'shared/types/views';
import { useDashboardTab } from '@/contexts/DashboardTabContext';
import type { PersonDrillIn } from '@/lib/person-drill-in';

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
    /**
     * List arrangements for the other two tabs (`?promptSort=`, `?promptStatus=`,
     * `?promptQ=`, `?peopleSort=`, `?peopleQ=`), validated in `page.tsx`.
     *
     * Tab-scoped names, not a shared `sort`/`q`: every tab below is mounted at
     * once and hidden with CSS, so one shared search param would have the Inbox
     * firing `/replies/search` for whatever was typed into another tab's box.
     */
    initialPromptSort?: PromptSortKey;
    initialPromptStatus?: PromptStatusFilter;
    initialPromptQuery?: string;
    initialPeopleSort?: PeopleSortKey;
    initialPeopleQuery?: string;
    /** The Relationships drill-in from the URL (`?view=`, `?theirPromptId=`), parsed in `page.tsx`. */
    initialPeopleDrillIn?: PersonDrillIn;
    currentOrgId?: string | null;
    orgOptions?: OrgOption[];
}

/**
 * Off until switching orgs takes effect (`docs/ux-audit-2026-07.md` M3).
 * `POST /users/switch-org` only checks membership: it never stores the choice
 * or re-issues the session with a new `currentOrg` claim, and nothing in the
 * product is scoped by org yet (`specs/organizations.md`). A switcher that
 * changes nothing is worse than none, so it stays hidden. Turn this on in the
 * same change that makes the BFF re-mint the session, and have
 * `OrgContextSwitcher` hard-reload and report failures when it does.
 */
const ORG_SWITCHER_ENABLED = false;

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
    initialPromptSort,
    initialPromptStatus,
    initialPromptQuery,
    initialPeopleSort,
    initialPeopleQuery,
    initialPeopleDrillIn,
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
        // A column, so the switcher row and the active tab share the height
        // rather than stacking an `h-full` pane under a 44px row: that
        // overflowed by the row's height, and `main` is `overflow-hidden`, so
        // every multi-org user lost the bottom of every tab
        // (`docs/ux-audit-2026-07.md` S3). Panes take what is left with
        // `flex-1 min-h-0`.
        <div className="flex h-full flex-col">
            {/* Org context switcher — only for users in 2+ orgs, and only once
                switching does something (ORG_SWITCHER_ENABLED). */}
            {ORG_SWITCHER_ENABLED && orgOptions.length >= 2 && (
                <div className="shrink-0 px-4 py-2 border-b border-border/50">
                    <OrgContextSwitcher currentOrgId={currentOrgId ?? null} orgs={orgOptions} />
                </div>
            )}
            <div className={activeTab === 'inbox' ? 'min-h-0 flex-1' : 'hidden'}>
                {/* Inbox tab — the cross-prompt replies feed (component still
                    named RepliesTab; same follow-up as PromptsTab below). */}
                <RepliesTab
                    initialReplyId={initialReplyId}
                    initialPromptId={activePromptId ?? null}
                    initialStatus={initialFeedStatus}
                    initialReadStatus={initialFeedReadStatus}
                    initialSearchQuery={initialSearchQuery}
                    initialPrompts={initialPrompts}
                />
            </div>
            <div className={activeTab === 'prompts' ? 'min-h-0 flex-1' : 'hidden'}>
                {/* Prompts tab — the user's prompts list (component still named
                    PromptsTab; internal rename is a follow-up). */}
                <PromptsTab
                    initialPrompts={initialPrompts}
                    activePromptId={activePromptId ?? null}
                    justPublished={justPublished}
                    initialSort={initialPromptSort}
                    initialStatus={initialPromptStatus}
                    initialQuery={initialPromptQuery}
                />
            </div>
            <div className={activeTab === 'relationships' ? 'min-h-0 flex-1' : 'hidden'}>
                <PeoplePageClient
                    initialPersonId={initialPersonId}
                    currentOrgId={currentOrgId}
                    initialSort={initialPeopleSort}
                    initialQuery={initialPeopleQuery}
                    initialDrillIn={initialPeopleDrillIn}
                />
            </div>
        </div>
    );
}
