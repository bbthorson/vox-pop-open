'use client';

import React from 'react';
import Link from 'next/link';
import { Container } from '@/components/layout/Container';

const footerColumns = [
  {
    title: 'Product',
    links: [
      { label: 'For Creators', href: '/' },
      { label: 'For Networks', href: '/growth' },
    ],
  },
  {
    title: 'Developers',
    links: [
      { label: 'Open Standards', href: '/open' },
      { label: 'API Docs', href: '/docs' },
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
                {column.links.map((link) => (
                  <Link
                    key={link.href}
                    href={link.href}
                    className="text-sm text-muted-foreground hover:text-foreground transition-colors"
                  >
                    {link.label}
                  </Link>
                ))}
              </div>
            ))}
          </div>
        </div>
      </Container>
    </footer>
  );
};

export default AppFooter;
