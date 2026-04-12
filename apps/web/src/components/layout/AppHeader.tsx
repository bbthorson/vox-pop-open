'use client';

import React from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import { Settings, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { APP_CONFIG } from '@/config/app';

interface AppHeaderProps {
    /** Header variant determines which features are shown */
    variant?: 'public' | 'dashboard' | 'focus';
    /** Optional page title (shown in dashboard and focus variants) */
    title?: string;
    /** Search bar element (displayed in center area on dashboard) */
    search?: React.ReactNode;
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
 */
export function AppHeader({
    variant = 'public',
    title,
    search,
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
    const logoHref = isDashboard || isFocus ? '/dashboard' : '/';

    return (
        <header
            data-testid="header-container"
            className={cn(
                "h-14 md:h-16 border-b border-border bg-background flex items-center justify-between px-4 md:px-6 relative",
                isDashboard && "sticky top-0 z-30",
                isFocus && "bg-transparent border-transparent",
                className
            )}
        >
            {/* Left: Logo + Title */}
            <div className="flex items-center gap-4">
                {/* Logo - Hidden on Dashboard Desktop (Sidebar handles it) */}
                <Link
                    href={logoHref}
                    data-testid="header-logo"
                    className={cn(
                        "flex items-center gap-2",
                        // Hide logo completely on dashboard desktop (Sidebar handles it)
                        // Show on mobile since sidebar is hidden and we use bottom nav
                        isDashboard ? "flex md:hidden" : "flex"
                    )}
                >
                    <Image src="/favicon.svg" alt={`${APP_CONFIG.NAME} Logo`} width={32} height={32} className="h-8 w-8" />
                    <span className="font-bold text-lg hidden md:block">
                        {APP_CONFIG.NAME}
                    </span>
                </Link>

                {/* Title (dashboard and focus) */}
                {title && (isDashboard || isFocus) && (
                    <>
                        <div className={cn("h-4 w-px bg-border mx-2", isDashboard && "hidden")} />
                        <h1 className="text-lg font-semibold">{title}</h1>
                    </>
                )}

                {/* Public Navigation — hidden on prompt pages where actions are shown */}
                {!isDashboard && !isFocus && !actions && (
                    <nav className="hidden md:flex items-center gap-6 ml-6">
                        <Link href="/" className={cn("text-sm font-medium transition-colors hover:text-foreground", pathname === '/' ? "text-foreground" : "text-muted-foreground")}>
                            For Creators
                        </Link>
                        <Link href="/growth" className={cn("text-sm font-medium transition-colors hover:text-foreground", pathname === '/growth' ? "text-foreground" : "text-muted-foreground")}>
                            For Networks
                        </Link>
                        <Link href="/open" className={cn("text-sm font-medium transition-colors hover:text-foreground", pathname === '/open' ? "text-foreground" : "text-muted-foreground")}>
                            Open
                        </Link>
                        <Link href="/pricing" className={cn("text-sm font-medium transition-colors hover:text-foreground", pathname === '/pricing' ? "text-foreground" : "text-muted-foreground")}>
                            Pricing
                        </Link>
                    </nav>
                )}
            </div>

            {/* Center: Search (dashboard) or custom center content (public prompt) */}
            {isDashboard && search && (
                <div className="flex-1 min-w-0 max-w-md mx-4">
                    {search}
                </div>
            )}
            {center && !isDashboard && (
                <div className="absolute left-1/2 -translate-x-1/2">
                    {center}
                </div>
            )}

            {/* Right: Actions + Settings */}
            {(isDashboard || isFocus || actions) && (
                <div className="flex items-center gap-2 flex-shrink-0">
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
                            <Link href="/dashboard" title="Close" aria-label="Close">
                                <X className="h-6 w-6" />
                            </Link>
                        </Button>
                    )}
                </div>
            )}
        </header>
    );
}

export default AppHeader;
