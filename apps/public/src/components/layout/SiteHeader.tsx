import { useState } from 'react';
import { Menu, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';
import { PublicPageHeaderAction } from '@/components/public/PublicPromptHeaderActions';

/**
 * The one header for the whole public web.
 *
 * apps/public serves two surfaces that used to be two apps, and the Astro
 * consolidation left them with two headers: this one (marketing nav) and an
 * inline `<header>` inside PublicShell (wordmark + centred @handle + auth
 * action). They drifted immediately — see the INBOX_BASE_URL note below.
 *
 * What kept them apart was the capture surface's centred `@handle`, which the
 * marketing nav had nowhere to put. That slot is gone: the prompt hero already
 * carries the creator's identity (avatar + "asked by …" in PublicPrompt), so
 * the header rendered it a second time and a visitor saw `@bbthorson` up top
 * and "asked by Brad" below. The hero byline won; the header slot went away and
 * the two components collapsed into this one.
 *
 * The remaining differences are real and stay as variants:
 *  - `marketing` — nav links + a mobile menu, capped to the same 80rem the
 *    marketing `Container size="lg"` uses so the wordmark lines up with the
 *    content below it.
 *  - `public`    — no nav (the capture surface has one job), the 72rem
 *    editorial column, and `h-14` at every width. Prompt pages live inside a
 *    `h-dvh` shell whose one-viewport budget was measured against a 56px
 *    header (see the dot-sizing note in PublicPrompt.tsx); marketing's
 *    `md:h-16` is not worth re-measuring that for.
 */
type SiteHeaderVariant = 'marketing' | 'public';

const NAV_LINKS = [
  { label: 'For Creators', href: '/' },
  { label: 'For Networks', href: '/growth' },
  { label: 'Pricing', href: '/pricing' },
  { label: 'Help', href: '/help' },
] as const;

/**
 * Sign-in / dashboard live on the INBOX origin (apps/web), not here.
 *
 * This was `APP_CONFIG.BASE_URL`, which apps/marketing pinned at
 * `inbox.voxpop.audio` precisely so these links left the apex — its
 * .env.production said so out loud ("BASE_URL must not be the apex, or the
 * Sign in / Get started links would loop"). The consolidated
 * apps/public/.env.production sets BASE_URL to the apex, because for *this*
 * app that is the correct self-origin. Nothing re-pointed the links, so every
 * marketing CTA started resolving to `voxpop.audio/login`, which this app does
 * not serve: it falls through to the `[handle]` catch-all and 404s.
 *
 * INBOX_BASE_URL is the field that means "the dashboard origin" regardless of
 * which app reads it — the same fix PublicPageHeaderAction already carries.
 */
const INBOX_URL = APP_CONFIG.INBOX_BASE_URL;

export default function SiteHeader({
  variant = 'marketing',
  currentPath = '/',
}: {
  variant?: SiteHeaderVariant;
  currentPath?: string;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const isMarketing = variant === 'marketing';

  return (
    <header
      className={cn(
        // shrink-0: on prompt pages this sits in a `h-dvh` flex column that
        // must not squeeze the chrome to make room for the dots.
        'relative shrink-0 w-full border-b border-border/50 bg-background',
        isMarketing ? 'h-14 md:h-16' : 'h-14',
      )}
    >
      <div
        className={cn(
          'mx-auto w-full h-full flex items-center justify-between gap-2',
          isMarketing ? 'max-w-7xl px-4 md:px-6' : 'max-w-editorial px-6',
        )}
      >
        <div className="flex items-center gap-4">
          {/* Relative, deliberately: since the consolidation the marketing
              apex and this capture surface are the same origin, so `/` is the
              front door from both. */}
          <a href="/" className="flex items-center gap-2">
            <span className="font-heading font-bold text-lg">{APP_CONFIG.NAME}</span>
          </a>

          {isMarketing && (
            <nav className="hidden md:flex items-center gap-6 ml-6">
              {NAV_LINKS.map((link) => (
                <a
                  key={link.href}
                  href={link.href}
                  className={cn(
                    'text-sm font-medium transition-colors hover:text-foreground',
                    currentPath === link.href ? 'text-foreground' : 'text-muted-foreground'
                  )}
                >
                  {link.label}
                </a>
              ))}
            </nav>
          )}
        </div>

        {isMarketing ? (
          <div className="hidden md:flex items-center gap-2 flex-shrink-0">
            <Button variant="ghost" size="sm" asChild>
              <a href={`${INBOX_URL}/login`}>Sign in</a>
            </Button>
            <Button size="sm" asChild>
              <a href={`${INBOX_URL}/dashboard`}>Get started</a>
            </Button>
          </div>
        ) : (
          // Auth-aware: signed-in creators get the dashboard icon instead of a
          // sign-in link. Firebase-free — it reads the AuthPort scope, which
          // defaults to the stub adapter (`signed-out`) outside a provider.
          <PublicPageHeaderAction />
        )}

        {isMarketing && (
          <Button
            variant="ghost"
            size="icon"
            className="md:hidden"
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((o) => !o)}
          >
            {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </Button>
        )}
      </div>

      {isMarketing && menuOpen && (
        <div className="absolute top-full left-0 right-0 z-40 border-b border-border bg-background md:hidden">
          <nav className="flex flex-col gap-1 p-4">
            {NAV_LINKS.map((link) => (
              <a
                key={link.href}
                href={link.href}
                onClick={() => setMenuOpen(false)}
                className={cn(
                  'rounded-md px-2 py-2 text-base font-medium transition-colors hover:bg-muted',
                  currentPath === link.href ? 'text-foreground' : 'text-muted-foreground'
                )}
              >
                {link.label}
              </a>
            ))}
            <div className="mt-3 flex flex-col gap-2">
              <Button variant="ghost" asChild className="w-full">
                <a href={`${INBOX_URL}/login`}>Sign in</a>
              </Button>
              <Button asChild className="w-full">
                <a href={`${INBOX_URL}/dashboard`}>Get started</a>
              </Button>
            </div>
          </nav>
        </div>
      )}
    </header>
  );
}
