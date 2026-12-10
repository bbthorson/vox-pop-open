import { cn } from '@vox-pop/ui/lib/utils';
import { AdminNav } from './AdminNav';

/**
 * The operator console's chrome (`specs/admin-dashboard.md` § 9).
 *
 * Workspace register — same tokens, same density as the dashboard — with **one
 * deliberate deviation: a persistent warning strip**, on every `(admin)` route,
 * naming the acting operator.
 *
 * The failure mode it prevents is specific: an operator, three tabs deep, taking
 * a destructive action believing they are in their own account. The console
 * shows *other people's* data in a layout that otherwise looks exactly like the
 * creator dashboard, and the strip is the cheapest possible defense against that
 * confusion.
 *
 * **It is not dismissible, and must not become dismissible.** A warning that can
 * be cleared is absent precisely on the long session where the mistake happens.
 *
 * Once the console moves to `admin.voxpop.audio` (§ 4) the address bar becomes
 * the stronger signal and this drops to the second line of defense — keep it
 * anyway. It is what covers a screenshot, a shared tab, and the pre-cutover
 * interim at `/admin` on the inbox host.
 */

interface AdminChromeProps {
    /** The acting admin's handle, when they have a Vox Pop profile. */
    handle: string | null;
    /** Their verified DID — the identity the audit log records. */
    did: string;
    children: React.ReactNode;
}

export function AdminChrome({ handle, did, children }: AdminChromeProps) {
    // The handle is a convenience; the DID is the identity. When there is no
    // profile, showing the DID is strictly better than showing nothing — it is
    // still an unambiguous answer to "who am I acting as right now".
    const actor = handle ? `@${handle}` : did;

    return (
        <div className="min-h-dvh bg-background flex flex-col font-sans">
            <a
                href="#main-content"
                className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[60] focus:px-4 focus:py-2 focus:bg-primary focus:text-primary-foreground focus:rounded-md focus:shadow-lg focus:outline-hidden focus:ring-2 focus:ring-ring"
            >
                Skip to main content
            </a>
            <div
                // `--warning` from the shared token set, so the strip follows
                // the theme rather than pinning a hex the design system would
                // then have two copies of.
                className={cn(
                    'sticky top-0 z-50 flex items-center justify-between gap-4',
                    'bg-warning text-warning-foreground',
                    'px-4 py-1.5 text-xs font-semibold tracking-wide uppercase',
                )}
                // Announced rather than silent: a screen-reader user gets the
                // same "you are not in your own account" signal a sighted user
                // gets from the colour.
                role="status"
            >
                <span>Admin — {actor}</span>
                <span className="font-normal normal-case opacity-80">
                    Viewing other people&apos;s data
                </span>
            </div>

            <AdminNav />

            <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 outline-hidden">
                {children}
            </main>
        </div>
    );
}
