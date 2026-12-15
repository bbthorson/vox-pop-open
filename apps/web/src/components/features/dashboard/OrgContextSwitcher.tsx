'use client';

import React, { useCallback } from 'react';
import { Building2, ChevronDown, User } from 'lucide-react';
import { Button } from '@vox-pop/ui/components/ui/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@vox-pop/ui/components/ui/dropdown-menu';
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
 * Org context switcher for the dashboard header. Renders for anyone in at
 * least one org: "Personal" is always the other choice.
 *
 * The context is the `?org=` search param (`active-org.tsx`), so switching is a
 * navigation, not an API call: the page re-renders on the server for the new
 * context, which validates the org against the viewer's memberships. A HARD
 * navigation, so every client cache seeded for the old context is thrown away
 * rather than shown under the new one. The other dashboard params are dropped
 * with it: a deep-linked prompt or person may not exist in the other context.
 */
export function OrgContextSwitcher({ currentOrgId, orgs }: OrgContextSwitcherProps) {
    const handleSwitch = useCallback((orgId: string | null) => {
        if (orgId === currentOrgId) return;
        const url = new URL(window.location.href);
        url.search = '';
        if (orgId) url.searchParams.set('org', orgId);
        const tab = new URL(window.location.href).searchParams.get('tab');
        if (tab) url.searchParams.set('tab', tab);
        window.location.assign(url.toString());
    }, [currentOrgId]);

    if (orgs.length < 1) return null;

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
