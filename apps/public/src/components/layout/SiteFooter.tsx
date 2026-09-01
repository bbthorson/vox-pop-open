import { Container } from '@/components/layout/Container';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

type FooterLink = { label: string; href: string; external?: boolean };

const footerColumns: { title: string; links: FooterLink[] }[] = [
  {
    title: 'Product',
    links: [
      // Kept in step with NAV_LINKS in SiteHeader — the two drifted here, which
      // is how "For Creators" survived a rename it was supposed to be part of.
      { label: 'For podcasters', href: '/' },
      { label: 'For networks', href: '/growth' },
      { label: 'Pricing', href: '/pricing' },
      { label: 'Help', href: '/help' },
    ],
  },
  {
    title: 'Open Source',
    links: [
      { label: 'Antiphony Docs', href: APP_CONFIG.DOCS_URL, external: true },
    ],
  },
  {
    title: 'Legal',
    links: [
      { label: 'Privacy', href: '/privacy' },
      { label: 'Terms', href: '/terms' },
    ],
  },
];

/**
 * The marketing footer, in the register: mono small-caps column labels (the
 * meta layer), `border-rule` hairline, and the two-dot string as the sign-off
 * mark. The string here is solid — the connected state — because by the
 * bottom of any page on this site a reply either exists or is one section up.
 *
 * The SVG is the same drawing as `features/landing/StringMark.astro`, inlined
 * because this is a React component and cannot import an Astro one.
 */
export default function SiteFooter() {
  return (
    <footer className="border-t border-rule py-10 md:py-14 bg-background">
      <Container size="lg">
        <div className="flex flex-col md:flex-row justify-between gap-10">
          <div className="flex flex-col gap-3">
            <svg
              width={96}
              height={22}
              viewBox="0 0 96 22"
              className="block overflow-visible"
              aria-hidden="true"
              focusable="false"
            >
              <path
                d="M14,8 Q48,17 82,8"
                stroke="hsl(var(--rule))"
                strokeWidth={2}
                fill="none"
                strokeLinecap="round"
              />
              <circle cx={8} cy={8} r={4.5} fill="hsl(var(--primary))" />
              <circle cx={88} cy={8} r={4.5} fill="none" stroke="hsl(var(--accent-warm))" strokeWidth={2} />
            </svg>
            <span className="font-heading font-bold text-foreground">{APP_CONFIG.NAME}</span>
            <p className="font-mono text-2xs uppercase tracking-[0.12em] text-ink-subtle">
              &copy; {new Date().getFullYear()} {APP_CONFIG.NAME} · All rights reserved
            </p>
          </div>

          <div className="flex gap-12 md:gap-16">
            {footerColumns.map((column) => (
              <div key={column.title} className="flex flex-col gap-2">
                <span className="font-mono text-2xs uppercase tracking-[0.14em] text-ink-subtle border-b border-rule pb-1.5 mb-1">
                  {column.title}
                </span>
                {column.links.map((link) =>
                  link.external ? (
                    <a
                      key={link.href}
                      href={link.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-sm text-muted-foreground hover:text-foreground transition-colors"
                    >
                      {link.label}
                    </a>
                  ) : (
                    <a
                      key={link.href}
                      href={link.href}
                      className="text-sm text-muted-foreground hover:text-foreground transition-colors"
                    >
                      {link.label}
                    </a>
                  )
                )}
              </div>
            ))}
          </div>
        </div>
      </Container>
    </footer>
  );
}
