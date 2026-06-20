'use client';

import React from 'react';
import Link from 'next/link';
import { Container } from '@/components/layout/Container';
import { APP_CONFIG } from '@/config/app';

type FooterLink = { label: string; href: string; external?: boolean };

// Marketing + legal pages live on the canonical marketing site (apps/marketing,
// at the apex), not in apps/web — so these cross-link out as external links.
// Developer docs likewise live on the Starlight site.
const M = APP_CONFIG.MARKETING_URL;
const footerColumns: { title: string; links: FooterLink[] }[] = [
  {
    title: 'Product',
    links: [
      { label: 'For Creators', href: M, external: true },
      { label: 'For Networks', href: `${M}/growth`, external: true },
      { label: 'Pricing', href: `${M}/pricing`, external: true },
      { label: 'Help', href: `${M}/help`, external: true },
    ],
  },
  {
    title: 'Developers',
    links: [
      { label: 'Open Standards', href: `${M}/open`, external: true },
      { label: 'Developer Docs', href: APP_CONFIG.DOCS_URL, external: true },
    ],
  },
  {
    title: 'Legal',
    links: [
      { label: 'Privacy', href: `${M}/privacy`, external: true },
      { label: 'Terms', href: `${M}/terms`, external: true },
    ],
  },
];

const AppFooter: React.FC = () => {
  return (
    <footer className="border-t border-border py-8 md:py-12">
      <Container size="lg">
        <div className="flex flex-col md:flex-row justify-between gap-8">
          {/* Brand */}
          <div className="flex flex-col gap-2">
            <span className="font-bold text-foreground">Vox Pop</span>
            <p className="text-sm text-muted-foreground">
              &copy; {new Date().getFullYear()} Vox Pop. All rights reserved.
            </p>
          </div>

          {/* Link columns */}
          <div className="flex gap-12 md:gap-16">
            {footerColumns.map((column) => (
              <div key={column.title} className="flex flex-col gap-2">
                <span className="text-xs font-medium text-muted-foreground/60 uppercase tracking-wider">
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
                    <Link
                      key={link.href}
                      href={link.href}
                      className="text-sm text-muted-foreground hover:text-foreground transition-colors"
                    >
                      {link.label}
                    </Link>
                  )
                )}
              </div>
            ))}
          </div>
        </div>
      </Container>
    </footer>
  );
};

export default AppFooter;
