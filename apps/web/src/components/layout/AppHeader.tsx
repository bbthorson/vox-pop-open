'use client';

import React from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import { Settings, X } from 'lucide-react';
import { Button } from '@vox-pop/ui/components/ui/button';
import { cn } from '@vox-pop/ui/lib/utils';
import {
    APP_HEADER_BAR,
    APP_HEADER_BRAND,
    APP_HEADER_BRAND_MARK,
    APP_HEADER_BRAND_WORDMARK,
    APP_HEADER_HEIGHT,
    APP_HEADER_LEFT,
    APP_HEADER_MEASURE,
    APP_HEADER_RIGHT,
    APP_HEADER_ROW,
} from '@vox-pop/ui/config/app-header';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

interface AppHeaderProps {
    /** Header variant determines which features are shown */
    variant?: 'public' | 'dashboard' | 'focus';
    /** Optional page title (shown in dashboard and focus variants) */
    title?: string;
    /** Centered content (e.g. @handle on public prompt pages) */
    center?: React.ReactNode;
    /** Action buttons to display (typically "New Prompt" etc.) */
    actions?: React.ReactNode;
    /** Whether to show the settings button (dashboard only) */
    showSettings?: boolean;
    /** Callback to open settings overlay instead of navigating (dashboard only) */
    onSettingsClick?: () => void;
    /** Additional CSS classes */
    className?: string;
}

/**
 * Unified header component used across all layouts.
 *
 * Variants:
 * - `public`: Simple header with logo, links to dashboard if authenticated
 * - `dashboard`: Full header with logo, title, actions, and settings
 * - `focus`: Minimal header with logo and title for distraction-free pages
 *
 * Geometry (bar, row, measure, clusters, brand lockup) comes from
 * `@vox-pop/ui/config/app-header`, shared with apps/public's `SiteHeader` —
 * the two bars are deliberate twins and the module explains why they can't be
 * one component. Anything structural belongs there, not inline here; what
 * stays local is this app's own content: the title, the centred slot, and the
 * settings/close affordances.
 */
export function AppHeader({
    variant = 'public',
    title,
    center,
    actions,
    showSettings = false,
    onSettingsClick,
    className,
}: AppHeaderProps) {
    const pathname = usePathname();
    const isDashboard = variant === 'dashboard';
    const isFocus = variant === 'focus';

    // In focus mode, we show a close button unless we are on the onboarding page
    const showCloseButton = isFocus && pathname !== '/onboard';

    // Determine the logo link destination
    const logoHref = '/';

    return (
        <header
            data-testid="header-container"
            className={cn(
                APP_HEADER_BAR,
                APP_HEADER_HEIGHT,
                isDashboard && "sticky top-0 z-30",
                isFocus && "bg-transparent border-transparent",
                className
            )}
        >
            {/* The row. Dashboard spans its column edge to edge (the sidebar is
                the left gutter); focus pages cap to the same 80rem measure the
                marketing bar uses, so the lockup sits over the centred card
                rather than out at the viewport edge. */}
            <div className={cn(APP_HEADER_ROW, isDashboard ? APP_HEADER_MEASURE.full : APP_HEADER_MEASURE.wide)}>
                {/* Left: Logo + Title */}
                <div className={APP_HEADER_LEFT}>
                    {/* Logo - Hidden on Dashboard Desktop (Sidebar handles it) */}
                    <Link
                        href={logoHref}
                        data-testid="header-logo"
                        className={cn(
                            APP_HEADER_BRAND,
                            // Hide logo completely on dashboard desktop (Sidebar handles it)
                            // Show on mobile since sidebar is hidden and we use bottom nav
                            isDashboard && "md:hidden"
                        )}
                    >
                        <Image
                            src="/favicon.svg"
                            alt={`${APP_CONFIG.NAME} Logo`}
                            width={32}
                            height={32}
                            className={APP_HEADER_BRAND_MARK}
                        />
                        {/* Shown at every width, as on apps/public. It used to be
                            `hidden md:block`, which meant the only breakpoint that
                            rendered the wordmark here was the one where the
                            dashboard hides the whole lockup — so on the dashboard
                            the wordmark was unreachable, and elsewhere mobile got a
                            bare mark while the capture surface got a bare wordmark. */}
                        <span className={APP_HEADER_BRAND_WORDMARK}>
                            {APP_CONFIG.NAME}
                        </span>
                    </Link>

                    {/* Title (dashboard and focus) */}
                    {title && (isDashboard || isFocus) && (
                        <>
                            <div className={cn("h-4 w-px bg-border mx-2 shrink-0", isDashboard && "hidden")} />
                            <h1 className="text-lg font-semibold truncate">{title}</h1>
                        </>
                    )}
                </div>

                {/* Center: custom center content (public prompt).
                    Absolute against the bar, not the row, so it centres on the
                    viewport regardless of the row's measure. */}
                {center && !isDashboard && (
                    <div className="absolute left-1/2 -translate-x-1/2">
                        {center}
                    </div>
                )}

                {/* Right: Actions + Settings */}
                {(isDashboard || isFocus || actions) && (
                    <div className={APP_HEADER_RIGHT}>
                        {/* Injected Actions (e.g. New Prompt button) */}
                        {actions}

                        {/* Settings (dashboard only) */}
                        {isDashboard && showSettings && (
                            onSettingsClick ? (
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="text-muted-foreground"
                                    onClick={onSettingsClick}
                                    title="Settings"
                                    aria-label="Settings"
                                    data-testid="header-settings-button"
                                >
                                    <Settings className="h-5 w-5" />
                                </Button>
                            ) : (
                                <Button variant="ghost" size="icon" className="text-muted-foreground" asChild>
                                    <Link href="/settings" title="Settings" aria-label="Settings" data-testid="header-settings-button">
                                        <Settings className="h-5 w-5" />
                                    </Link>
                                </Button>
                            )
                        )}

                        {/* Close Button (Focus Mode) */}
                        {showCloseButton && (
                            <Button variant="ghost" size="icon" className="text-muted-foreground" asChild>
                                <Link href="/" title="Close" aria-label="Close">
                                    <X className="h-6 w-6" />
                                </Link>
                            </Button>
                        )}
                    </div>
                )}
            </div>
        </header>
    );
}
