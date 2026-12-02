import { Container } from '@/components/layout/Container';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { MetaLabel } from '@vox-pop/ui/components/ui/meta-label';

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
      { label: 'Why AT Protocol', href: '/atproto' },
      { label: 'Help', href: '/help' },
    ],
  },
  {
    // The footer, not the header: the header nav is for podcasters deciding
    // whether to sign up, and the API and embed docs are for whoever builds
    // on top of them.
    title: 'Developers',
    links: [
      { label: 'API & embeds', href: '/developers' },
      { label: 'Antiphony Docs', href: APP_CONFIG.DOCS_URL, external: true },
    ],
  },
  {
    title: 'Legal',
    links: [
      { label: 'Privacy', href: '/privacy' },
      { label: 'Terms', href: '/terms' },
      { label: 'Subprocessors', href: '/subprocessors' },
    ],
  },
];

/**
 * The marketing footer, in the register: mono small-caps column labels (the
 * meta layer) over a `border-rule` hairline. No mark — the two-dot vocabulary
 * appears on this site only where it can be pressed (the live widget in
 * DemoEmbed.astro).
 */
export default function SiteFooter() {
  return (
    <footer className="border-t border-rule py-10 md:py-14 bg-background">
      <Container size="lg">
        <div className="flex flex-col md:flex-row justify-between gap-10">
          <div className="flex flex-col gap-3">
            <span className="font-heading font-bold text-foreground">{APP_CONFIG.NAME}</span>
            <MetaLabel as="p" size="2xs" className="text-ink-subtle">
              &copy; {new Date().getFullYear()} {APP_CONFIG.NAME} · All rights reserved
            </MetaLabel>
          </div>

          <div className="flex flex-wrap gap-x-10 gap-y-8 md:gap-16">
            {footerColumns.map((column) => (
              <div key={column.title} className="flex flex-col gap-2">
                <MetaLabel size="2xs" className="text-ink-subtle border-b border-rule pb-1.5 mb-1">
                  {column.title}
                </MetaLabel>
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
