import { cn } from '@vox-pop/ui/lib/utils';

/** How the badge reads a count: exact up to 99, then "99+". */
export function formatUnreadCount(count: number): string {
    return count > 99 ? '99+' : String(count);
}

/**
 * The unread-replies pill on the Inbox nav item (`docs/ux-audit-2026-07.md`
 * S7). Coral with `primary-foreground` text (4.9:1 light, 6.1:1 dark); renders
 * nothing at zero. Decorative to assistive tech: each nav puts the count in the
 * item's accessible name instead, so it is announced once, as words.
 *
 * Not a DotMark: it is a count, not an audio state.
 */
export function NavUnreadBadge({ count, className }: { count: number; className?: string }) {
    if (count <= 0) return null;
    return (
        <span
            aria-hidden="true"
            data-testid="nav-unread-badge"
            className={cn(
                'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1',
                'bg-primary text-2xs font-semibold leading-none tabular-nums text-primary-foreground',
                className,
            )}
        >
            {formatUnreadCount(count)}
        </span>
    );
}

/** `"Inbox"` → `"Inbox, 3 unread"`; unchanged at zero. */
export function navLabelWithUnread(label: string, count: number): string {
    return count > 0 ? `${label}, ${formatUnreadCount(count)} unread` : label;
}
