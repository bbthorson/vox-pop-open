'use client';

import React, { useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Building2, ChevronDown, User } from 'lucide-react';
import { Button } from '@vox-pop/ui/components/ui/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@vox-pop/ui/components/ui/dropdown-menu';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { cn } from '@vox-pop/ui/lib/utils';

interface OrgOption {
    id: string;
    name: string;
    slug: string;
    role: string;
}

interface OrgContextSwitcherProps {
    currentOrgId: string | null;
    orgs: OrgOption[];
}

/**
 * Org context switcher for the dashboard header.
 * Only renders when the user belongs to 2+ orgs.
 *
 * NOT MOUNTED: `UnifiedDashboardClient` keeps it behind `ORG_SWITCHER_ENABLED`
 * (`docs/ux-audit-2026-07.md` M3). The switch-org endpoint verifies membership
 * but stores nothing and re-issues no session, so this has never changed the
 * viewer's context. Before turning it on: make the BFF re-mint the session with
 * the new `currentOrg`, replace the `router.refresh()` below with a hard reload
 * (a soft refresh re-renders with the old cookie), and report a failed switch
 * instead of only logging it.
 */
export function OrgContextSwitcher({ currentOrgId, orgs }: OrgContextSwitcherProps) {
    const router = useRouter();
    const authenticatedApi = useAuthenticatedApi();

    const handleSwitch = useCallback(async (orgId: string | null) => {
        if (orgId === currentOrgId) return;

        try {
            await authenticatedApi.post('/users/switch-org', { orgId });
            // See the docblock: this does not yet pick up a new context.
            router.refresh();
        } catch (err) {
            console.error('[OrgContextSwitcher] Failed to switch org:', err);
        }
    }, [authenticatedApi, currentOrgId, router]);

    // Don't render if user has fewer than 2 orgs
    if (orgs.length < 2) return null;

    const currentOrg = currentOrgId ? orgs.find(o => o.id === currentOrgId) : null;
    const label = currentOrg ? currentOrg.name : 'Personal';

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    variant="ghost"
                    size="sm"
                    className="gap-2 text-muted-foreground hover:text-foreground"
                >
                    {currentOrg ? (
                        <Building2 className="h-4 w-4" />
                    ) : (
                        <User className="h-4 w-4" />
                    )}
                    <span className="text-sm font-medium">{label}</span>
                    <ChevronDown className="h-3 w-3 opacity-50" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48">
                <DropdownMenuItem
                    onClick={() => handleSwitch(null)}
                    className={cn(!currentOrgId && 'bg-accent')}
                >
                    <User className="h-4 w-4 mr-2" />
                    Personal
                </DropdownMenuItem>
                {orgs.filter(o => o.id !== 'default').map(org => (
                    <DropdownMenuItem
                        key={org.id}
                        onClick={() => handleSwitch(org.id)}
                        className={cn(currentOrgId === org.id && 'bg-accent')}
                    >
                        <Building2 className="h-4 w-4 mr-2" />
                        {org.name}
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
