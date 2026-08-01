import { useState } from 'react';
import { Menu, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';

const NAV_LINKS = [
  { label: 'For Creators', href: '/' },
  { label: 'For Networks', href: '/growth' },
  { label: 'Pricing', href: '/pricing' },
  { label: 'Help', href: '/help' },
] as const;

const APP_URL = APP_CONFIG.BASE_URL;

export default function SiteHeader({ currentPath = '/' }: { currentPath?: string }) {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <header className="h-14 md:h-16 border-b border-border bg-background flex items-center justify-between px-4 md:px-6 relative">
      <div className="flex items-center gap-4">
        <a href="/" className="flex items-center gap-2">
          <span className="font-bold text-lg">{APP_CONFIG.NAME}</span>
        </a>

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
      </div>

      <div className="hidden md:flex items-center gap-2 flex-shrink-0">
        <Button variant="ghost" size="sm" asChild>
          <a href={`${APP_URL}/login`}>Sign in</a>
        </Button>
        <Button size="sm" asChild>
          <a href={`${APP_URL}/dashboard`}>Get started</a>
        </Button>
      </div>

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

      {menuOpen && (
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
