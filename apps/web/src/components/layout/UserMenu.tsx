'use client';

import React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CircleUserRound, LogOut, Settings } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@vox-pop/ui/components/ui/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@vox-pop/ui/components/ui/dropdown-menu';
import { getSessionTokenAdapter } from '@vox-pop/web-auth/lib/auth/session-token-adapter';

/**
 * The account menu at the right of the dashboard header: Settings and Log out,
 * one click from anywhere (`docs/ux-audit-2026-07.md` S6; log out used to sit
 * at the foot of the settings hub, two clicks away).
 *
 * The trigger is still a real `/settings` link, enhanced into a menu. Before
 * hydration a JS-only trigger drops clicks, which is why the old gear was a
 * plain link; this keeps that: until React attaches, a click simply goes to
 * Settings. Middle-click and Cmd/Ctrl-click keep their browser meaning too,
 * because only a plain left click is intercepted.
 *
 * Signs out through the session adapter singleton directly, not `useAuth()`:
 * the header renders inside `AppLayout`, above `AuthenticatedProviders`, where
 * auth hooks resolve to the signed-out stub. `getSessionTokenAdapter()` is the
 * same instance the scope holds, so its state change reaches the tree.
 */
export function UserMenu() {
    const router = useRouter();

    const handleLogout = async () => {
        try {
            const result = await getSessionTokenAdapter().signOut();
            if (!result.ok) {
                toast.error('Logout failed. Please try again.');
                return;
            }
            router.push('/');
        } catch (err) {
            console.error('[UserMenu] logout failed:', err);
            toast.error('Logout failed. Please try again.');
        }
    };

    return (
        <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="text-muted-foreground" asChild>
                    <Link
                        href="/settings"
                        aria-label="Account menu"
                        title="Account"
                        data-testid="header-settings-button"
                        onClick={(e) => {
                            // Plain left click: the menu opened on pointer-down;
                            // stay put. Modified clicks fall through to the href.
                            if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                                e.preventDefault();
                            }
                        }}
                    >
                        <CircleUserRound className="h-5 w-5" />
                    </Link>
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem asChild>
                    <Link href="/settings" data-testid="user-menu-settings">
                        <Settings className="mr-2 h-4 w-4" />
                        Settings
                    </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void handleLogout()} data-testid="user-menu-logout">
                    <LogOut className="mr-2 h-4 w-4" />
                    Log out
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
