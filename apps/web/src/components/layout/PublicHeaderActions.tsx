'use client';

import React from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useAuthState } from '@/components/auth/auth-adapter-scope';
import { APP_CONFIG } from '@/config/app';

/**
 * Public marketing nav links. Shared by the desktop header nav and the
 * mobile menu so they never drift. These point at the canonical marketing
 * site (the apex) — apps/web no longer serves marketing pages, so they're
 * absolute external URLs.
 */
const M = APP_CONFIG.MARKETING_URL;
export const PUBLIC_NAV_LINKS = [
    { label: 'For Creators', href: M },
    { label: 'For Networks', href: `${M}/growth` },
    { label: 'Open', href: `${M}/open` },
    { label: 'Pricing', href: `${M}/pricing` },
    { label: 'Help', href: `${M}/help` },
] as const;

/**
 * Auth-aware conversion CTA for the public header.
 *
 * Signed-out (the default on marketing pages): "Sign in" + "Get started".
 * Signed-in: a single "Dashboard" button. Uses the same `useAuthState()`
 * seam as `PublicPageHeaderAction` — the server/first-paint snapshot is
 * `signed-out`, so an authed visitor may briefly see the signed-out CTA
 * before the adapter settles. Acceptable for a header affordance (see
 * `auth-adapter-scope.tsx` and the CLAUDE.md AppLayout/stub-adapter note).
 *
 * `stacked` lays the buttons out full-width for the mobile sheet.
 */
export function PublicHeaderCTA({
    className,
    stacked = false,
}: {
    className?: string;
    stacked?: boolean;
}) {
    const authState = useAuthState();

    if (authState.status === 'signed-in') {
        return (
            <Button size="sm" asChild className={cn(stacked && 'w-full', className)}>
                <Link href="/dashboard">Dashboard</Link>
            </Button>
        );
    }

    return (
        <div
            className={cn(
                'flex items-center gap-2',
                stacked && 'flex-col items-stretch gap-3',
                className
            )}
        >
            <Button variant="ghost" size="sm" asChild className={cn(stacked && 'w-full')}>
                <Link href="/login">Sign in</Link>
            </Button>
            <Button size="sm" asChild className={cn(stacked && 'w-full')}>
                <Link href="/login">Get started</Link>
            </Button>
        </div>
    );
}
