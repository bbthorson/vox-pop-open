'use client';

import { useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import { Menu, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { APP_CONFIG } from '@/config/app';

/**
 * Marketing nav links — all internal to this static site.
 * Mirrors apps/web's PUBLIC_NAV_LINKS so the two stay visually consistent.
 */
const NAV_LINKS = [
  { label: 'For Creators', href: '/' },
  { label: 'For Networks', href: '/growth' },
  { label: 'Open', href: '/open' },
  { label: 'Pricing', href: '/pricing' },
  { label: 'Help', href: '/help' },
] as const;

/**
 * Static, auth-free header for the marketing site.
 *
 * Unlike apps/web's AppHeader, this knows nothing about auth state. The CTA
 * links straight into the app: "Get started" → /dashboard, which the app's
 * edge middleware bounces to /login for signed-out visitors (and returns them
 * via ?redirect after sign-in). So auth "fires from the app," and the
 * marketing site stays a pure static export with zero firebase/auth deps —
 * the marketing-purity the Plan D boundary lint enforces.
 */
const APP_URL = APP_CONFIG.BASE_URL;

export function SiteHeader() {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <header className="h-14 md:h-16 border-b border-border bg-background flex items-center justify-between px-4 md:px-6 relative">
      {/* Left: logo + desktop nav */}
      <div className="flex items-center gap-4">
        <Link href="/" className="flex items-center gap-2">
          <Image src="/favicon.svg" alt={`${APP_CONFIG.NAME} Logo`} width={32} height={32} className="h-8 w-8" />
          <span className="font-bold text-lg hidden md:block">{APP_CONFIG.NAME}</span>
        </Link>

        <nav className="hidden md:flex items-center gap-6 ml-6">
          {NAV_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className={cn(
                'text-sm font-medium transition-colors hover:text-foreground',
                pathname === link.href ? 'text-foreground' : 'text-muted-foreground'
              )}
            >
              {link.label}
            </Link>
          ))}
        </nav>
      </div>

      {/* Right: desktop CTA */}
      <div className="hidden md:flex items-center gap-2 flex-shrink-0">
        <Button variant="ghost" size="sm" asChild>
          <a href={`${APP_URL}/login`}>Sign in</a>
        </Button>
        <Button size="sm" asChild>
          <a href={`${APP_URL}/dashboard`}>Get started</a>
        </Button>
      </div>

      {/* Mobile menu toggle */}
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

      {/* Mobile menu panel */}
      {menuOpen && (
        <div className="absolute top-full left-0 right-0 z-40 border-b border-border bg-background md:hidden">
          <nav className="flex flex-col gap-1 p-4">
            {NAV_LINKS.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                onClick={() => setMenuOpen(false)}
                className={cn(
                  'rounded-md px-2 py-2 text-base font-medium transition-colors hover:bg-muted',
                  pathname === link.href ? 'text-foreground' : 'text-muted-foreground'
                )}
              >
                {link.label}
              </Link>
            ))}
            <div className="mt-3 flex flex-col gap-2">
              <Button variant="ghost" asChild className="w-full">
                <a href={`${APP_URL}/login`}>Sign in</a>
              </Button>
              <Button asChild className="w-full">
                <a href={`${APP_URL}/dashboard`}>Get started</a>
              </Button>
            </div>
          </nav>
        </div>
      )}
    </header>
  );
}

export default SiteHeader;
