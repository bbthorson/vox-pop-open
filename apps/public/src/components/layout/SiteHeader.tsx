import { useEffect, useRef, useState } from 'react';
import { Menu, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  APP_HEADER_BAR,
  APP_HEADER_BRAND,
  APP_HEADER_BRAND_MARK,
  APP_HEADER_BRAND_WORDMARK,
  APP_HEADER_HEIGHT,
  APP_HEADER_HEIGHT_COMPACT,
  APP_HEADER_LEFT,
  APP_HEADER_MEASURE,
  APP_HEADER_RIGHT,
  APP_HEADER_ROW,
} from '@vox-pop/ui/config/app-header';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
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
 *
 * The third bar is apps/web's `AppHeader` (dashboard + focus chrome), which
 * this file cannot import — it's a Next client component built on next/link,
 * next/image and usePathname, and this one is rendered from Astro. What the
 * two do share is `@vox-pop/ui/config/app-header`: the bar, row, measure,
 * cluster and brand-lockup classes below all come from there, so the geometry
 * is one decision even though the markup is two components. Read that module
 * before changing any structural class here.
 */
type SiteHeaderVariant = 'marketing' | 'public';

/**
 * The two public levels of specs/positioning.md — the user level at the apex,
 * the space level at /growth. The PDS level (/mvno) stays out of the nav on
 * purpose: it is a business-development conversation, not a signup.
 *
 * "For Creators" became "For podcasters" because `creators` is a
 * market-segment label rather than a word for people — docs/voice.md § 3.
 */
const NAV_LINKS = [
  { label: 'For podcasters', href: '/' },
  { label: 'For networks', href: '/growth' },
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

function isNavLinkActive(currentPath: string, href: string): boolean {
  if (href === '/') return currentPath === '/';
  return currentPath === href || currentPath.startsWith(`${href}/`);
}

export default function SiteHeader({
  variant = 'marketing',
  currentPath = '/',
}: {
  variant?: SiteHeaderVariant;
  currentPath?: string;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const isMarketing = variant === 'marketing';

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [menuOpen]);

  return (
    <header
      className={cn(
        // APP_HEADER_BAR carries the shrink-0 that keeps this off the dots'
        // budget inside the prompt page's `h-dvh` column.
        APP_HEADER_BAR,
        isMarketing ? APP_HEADER_HEIGHT : APP_HEADER_HEIGHT_COMPACT,
      )}
    >
      <div
        className={cn(
          APP_HEADER_ROW,
          isMarketing ? APP_HEADER_MEASURE.wide : APP_HEADER_MEASURE.editorial,
        )}
      >
        <div className={APP_HEADER_LEFT}>
          {/* Relative, deliberately: since the consolidation the marketing
              apex and this capture surface are the same origin, so `/` is the
              front door from both. */}
          <a href="/" className={APP_HEADER_BRAND}>
            {/* The mark was missing here — apps/web's bar has always been
                mark + wordmark, this one was wordmark alone, so a visitor
                crossing from the capture surface to the inbox met two
                different brands. Plain <img>: this component renders under
                Astro, which has no next/image. */}
            <img
              src="/favicon.svg"
              alt=""
              width={32}
              height={32}
              className={APP_HEADER_BRAND_MARK}
            />
            <span className={APP_HEADER_BRAND_WORDMARK}>{APP_CONFIG.NAME}</span>
          </a>

          {isMarketing && (
            <nav aria-label="Primary" className="hidden md:flex items-center gap-6 ml-6">
              {NAV_LINKS.map((link) => {
                const active = isNavLinkActive(currentPath, link.href);
                return (
                  <a
                    key={link.href}
                    href={link.href}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'text-sm font-medium transition-colors hover:text-foreground',
                      active ? 'text-foreground' : 'text-muted-foreground'
                    )}
                  >
                    {link.label}
                  </a>
                );
              })}
            </nav>
          )}
        </div>

        {/* One right cluster, always — the hamburger used to be a third,
            unwrapped child of the row, which is why the marketing bar's mobile
            slot didn't line up with anything. Inside, the desktop CTAs and the
            mobile menu toggle swap at `md`. */}
        <div className={APP_HEADER_RIGHT}>
          {isMarketing ? (
            <>
              <Button variant="ghost" size="sm" asChild className="hidden md:inline-flex">
                <a href={`${INBOX_URL}/login`}>Sign in</a>
              </Button>
              <Button size="sm" asChild className="hidden md:inline-flex">
                <a href={`${INBOX_URL}/dashboard`}>Get started</a>
              </Button>
              <Button
                ref={menuButtonRef}
                variant="ghost"
                size="icon"
                className="md:hidden"
                aria-label={menuOpen ? 'Close menu' : 'Open menu'}
                aria-expanded={menuOpen}
                aria-controls="mobile-nav"
                onClick={() => setMenuOpen((o) => !o)}
              >
                {menuOpen ? <X className="h-5 w-5" aria-hidden="true" /> : <Menu className="h-5 w-5" aria-hidden="true" />}
              </Button>
            </>
          ) : (
            // Auth-aware: signed-in creators get the dashboard icon instead of a
            // sign-in link. Adapter-free — it reads the AuthPort scope, which
            // defaults to the stub adapter (`signed-out`) outside a provider.
            <PublicPageHeaderAction />
          )}
        </div>
      </div>

      {isMarketing && menuOpen && (
        <div id="mobile-nav" className="absolute top-full left-0 right-0 z-40 border-b border-border bg-background md:hidden">
          <nav aria-label="Mobile primary" className="flex flex-col gap-1 p-4">
            {NAV_LINKS.map((link) => {
              const active = isNavLinkActive(currentPath, link.href);
              return (
                <a
                  key={link.href}
                  href={link.href}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setMenuOpen(false)}
                  className={cn(
                    'rounded-md px-2 py-2 text-base font-medium transition-colors hover:bg-muted',
                    active ? 'text-foreground' : 'text-muted-foreground'
                  )}
                >
                  {link.label}
                </a>
              );
            })}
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
