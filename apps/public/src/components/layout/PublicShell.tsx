import { cn } from '@vox-pop/ui/lib/utils';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import SiteHeader from '@/components/layout/SiteHeader';
import AuthenticatedProviders from '@/components/layout/AuthenticatedProviders';

/**
 * Minimal chrome for the public capture surface (replaces apps/web's
 * dashboard-aware AppLayout — see specs/apps-public-split.md). The whole app
 * is the editorial public surface, so `theme-editorial` is applied at the
 * root here rather than conditionally per-route.
 *
 * Variants derived from the pathname:
 *  - profile  `/@handle`            → header + scrollable main
 *  - prompt   `/@handle/promptId`   → header + one-viewport main + privacy
 *                                      footer.
 *
 * The header itself is the shared `SiteHeader` in its `public` variant — this
 * file used to inline its own, which is how the marketing and capture headers
 * drifted apart. The centred `@handle` that inline header carried is gone: the
 * prompt hero already names the creator (avatar + "asked by …"), so the header
 * was the second copy of the same fact.
 *
 * The chrome-less embed render is a separate app (apps/embed) — the in-app
 * `?mode=embed` variant was removed in Stream 4 F7 I.
 */
export type PublicShellVariant = 'prompt' | 'profile' | 'utility';

export default function PublicShell({
    children,
    pathname = '',
    variant,
}: {
    children: React.ReactNode;
    pathname?: string;
    variant?: PublicShellVariant;
}) {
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
    const resolvedVariant: PublicShellVariant =
        variant ?? (handle && segments.length >= 2 ? 'prompt' : handle ? 'profile' : 'utility');
    const isPromptPage = resolvedVariant === 'prompt';
    const isProfilePage = resolvedVariant === 'profile';

    return (
        <div
            className={cn(
                'theme-editorial min-h-dvh bg-background font-sans antialiased flex flex-col',
                // Pin prompt (reply-capture) pages to exactly one viewport.
                // Content that does not fit scrolls inside <main> (below);
                // nothing here may clip it.
                isPromptPage && 'h-dvh overflow-hidden',
            )}
        >
            <a
                href="#main-content"
                className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[60] focus:px-4 focus:py-2 focus:bg-primary focus:text-primary-foreground focus:rounded-md focus:shadow-lg focus:outline-hidden focus:ring-2 focus:ring-ring"
            >
                Skip to main content
            </a>
            <AuthenticatedProviders>
                <SiteHeader variant="public" />
            </AuthenticatedProviders>

            <main
                id="main-content"
                tabIndex={-1}
                className={cn(
                    'outline-hidden',
                    isPromptPage
                        // `overflow-y-auto`, not `overflow-hidden`, and
                        // `justify-center-safe`, not `justify-center`: when the
                        // content is taller than the viewport (a long title on
                        // a phone), plain centring overflows it evenly off the
                        // top and bottom and the hidden overflow cut the tops
                        // of the Listen dot and the bottom of the Reply ring.
                        // Safe centring falls back to top-aligned when it does
                        // not fit, and the rest scrolls. PublicPrompt's root
                        // has no `min-h-0`, so it grows to its content here.
                        ? 'flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center-safe'
                        : 'grow',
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
                plain `<a>`.

                Vertical rhythm is deliberately tight: this footer is
                `shrink-0` inside an `overflow-hidden` column, so every pixel
                here comes straight out of the dots' room on the prompt page.
                Was gap-4/pt-4/pb-6 (~64px of pure spacing); now ~46px. The
                legal links and the copyright share one wrapping row for the
                same reason: stacked, the copyright cost a second line. */}
            {(isPromptPage || isProfilePage) && (
                <footer className="shrink-0 w-full max-w-editorial mx-auto px-6 flex flex-col gap-3">
                    {isPromptPage && (
                        <p className="text-xs text-muted-foreground text-center">
                            Your response is private.
                        </p>
                    )}
                    <div className="pt-3 pb-4 border-t border-border/50 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5">
                        <nav aria-label="Legal" className="flex items-center gap-4 text-xs text-muted-foreground">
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
                            {isProfilePage && (
                                <a
                                    href={APP_CONFIG.MARKETING_URL}
                                    className="hover:text-foreground transition-colors"
                                >
                                    Open your own line
                                </a>
                            )}
                        </nav>
                        <p className="text-xs text-ink-subtle">
                            &copy; {new Date().getFullYear()} {APP_CONFIG.NAME}
                        </p>
                    </div>
                </footer>
            )}
        </div>
    );
}
