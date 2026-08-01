import { cn } from '@vox-pop/ui/lib/utils';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';
import {
    PublicPromptHeaderHandle,
    PublicPageHeaderAction,
} from '@/components/public/PublicPromptHeaderActions';

/**
 * Minimal chrome for the public capture surface (replaces apps/web's
 * dashboard-aware AppLayout — see specs/apps-public-split.md). The whole app
 * is the editorial public surface, so `theme-editorial` is applied at the
 * root here rather than conditionally per-route.
 *
 * Variants derived from the pathname:
 *  - profile  `/@handle`            → header (wordmark + sign-in) + scrollable main
 *  - prompt   `/@handle/promptId`   → header (wordmark + centered @handle +
 *                                      sign-in) + one-viewport main + privacy
 *                                      footer.
 *
 * The chrome-less embed render is a separate app (apps/embed) — the in-app
 * `?mode=embed` variant was removed in Stream 4 F7 I.
 */
export default function PublicShell({ children, pathname = '' }: { children: React.ReactNode; pathname?: string }) {
    const currentPath = pathname || (typeof window !== 'undefined' ? window.location.pathname : '');
    const segments = currentPath.split('/').filter(Boolean);

    // First segment is the (possibly `@`-prefixed) handle; a second segment
    // means we're on a prompt page. Static endpoints (feeds, api) never render
    // this shell — they return non-HTML responses.
    // `decodeURIComponent` throws a URIError on malformed percent-encoding
    // (e.g. `/%` or `/%g`); since this is the global shell, guard it so a bad
    // URL degrades to the raw segment instead of crashing the whole render.
    const handle = (() => {
        if (!segments[0]) return null;
        try {
            return decodeURIComponent(segments[0]).replace(/^@/, '');
        } catch {
            return segments[0].replace(/^@/, '');
        }
    })();
    const isPromptPage = !!handle && segments.length >= 2;

    return (
        <div
            className={cn(
                'theme-editorial min-h-dvh bg-background font-sans antialiased flex flex-col',
                // Pin prompt (reply-capture) pages to exactly one viewport.
                isPromptPage && 'h-dvh overflow-hidden',
            )}
        >
            <header className="shrink-0 w-full border-b border-border/50">
                <div className="relative mx-auto w-full max-w-editorial px-6 h-14 flex items-center justify-between gap-2">
                    {/* Wordmark → marketing home (the apex front door). */}
                    <a
                        href={APP_CONFIG.MARKETING_URL}
                        className="font-heading text-base font-bold text-foreground hover:text-primary transition-colors"
                    >
                        {APP_CONFIG.NAME}
                    </a>

                    {/* Centered @handle on prompt pages (links to the profile).
                        On sm+ it's absolutely centered so it stays at the true
                        middle of the wide editorial header regardless of the side
                        items' widths; on mobile it stays in the flex flow, where
                        gap-2 + justify-between prevent collisions. The transform is
                        sm-prefixed too, else it would shift the in-flow element on
                        mobile. */}
                    {isPromptPage && handle ? (
                        <div className="sm:absolute sm:left-1/2 sm:-translate-x-1/2">
                            <PublicPromptHeaderHandle handle={handle} />
                        </div>
                    ) : null}

                    <PublicPageHeaderAction />
                </div>
            </header>

            <main
                className={cn(
                    isPromptPage
                        ? 'flex-1 min-h-0 overflow-hidden flex flex-col items-center justify-center'
                        : 'flex-grow',
                )}
            >
                {children}
            </main>

            {/* Minimal footer on creator pages: privacy note (prompt only),
                legal links + copyright.

                The legal links are not decoration: this surface collects a
                phone number in the reply flow, and before this the only
                Privacy/Terms anywhere on it pointed at Google's reCAPTCHA
                policies. They live on the marketing apex (cross-origin), hence
                plain `<a>`. */}
            {handle && (
                <footer className="shrink-0 w-full max-w-editorial mx-auto px-6 flex flex-col gap-4">
                    {isPromptPage && (
                        <p className="text-xs text-muted-foreground text-center">
                            Your response is private.
                        </p>
                    )}
                    <div className="pt-4 pb-6 border-t border-border/50 flex flex-col items-center gap-2">
                        <nav className="flex items-center gap-4 text-xs text-muted-foreground">
                            <a
                                href={`${APP_CONFIG.MARKETING_URL}/privacy`}
                                className="hover:text-foreground transition-colors"
                            >
                                Privacy
                            </a>
                            <a
                                href={`${APP_CONFIG.MARKETING_URL}/terms`}
                                className="hover:text-foreground transition-colors"
                            >
                                Terms
                            </a>
                            {/* Reader-facing way into the product. Profile
                                pages are an indexable acquisition surface, and
                                until now the only in-app affordance on them was
                                the header sign-in — nothing told a visitor they
                                could do this too. Kept off the prompt page,
                                where the single job is recording a reply. */}
                            {!isPromptPage && (
                                <a
                                    href={APP_CONFIG.MARKETING_URL}
                                    className="hover:text-foreground transition-colors"
                                >
                                    Open your own line
                                </a>
                            )}
                        </nav>
                        <p className="text-xs text-muted-foreground/50 text-center">
                            &copy; {new Date().getFullYear()} {APP_CONFIG.NAME}
                        </p>
                    </div>
                </footer>
            )}
        </div>
    );
}
