import './globals.css';
import { Rubik, Arvo } from 'next/font/google';
import { ThemeProvider } from 'next-themes';
import type { Metadata, Viewport } from 'next';

import { cn } from '@/lib/utils';
import { APP_CONFIG } from '@/config/app';
import SiteHeader from '@/components/layout/SiteHeader';
import SiteFooter from '@/components/layout/SiteFooter';

const fontSans = Rubik({
  subsets: ['latin'],
  variable: '--font-rubik',
});

const fontHeading = Arvo({
  subsets: ['latin'],
  variable: '--font-arvo',
  weight: ['400', '700'],
});

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#F65831' },
    { media: '(prefers-color-scheme: dark)', color: '#0A0F1A' },
  ],
};

/** Shared by the meta description and the OG/Twitter cards. */
const SITE_DESCRIPTION =
  'Collect studio-quality voice messages from your audience. Ask a question, embed the recorder on your site, and drop the best replies straight into your edit.';

export const metadata: Metadata = {
  // The MARKETING origin, not the inbox. Relative canonical/OG URLs resolve
  // against this, so BASE_URL here would attribute every page to
  // inbox.voxpop.audio (the bug fixed 2026-07-28).
  metadataBase: new URL(APP_CONFIG.SITE_URL),
  title: {
    default: `${APP_CONFIG.NAME} — voice replies from your audience`,
    // Pages set a bare title (e.g. "Pricing") and this adds the brand. A page
    // that bakes the brand into its own `title` will double it up.
    template: `%s | ${APP_CONFIG.NAME}`,
  },
  description: SITE_DESCRIPTION,
  alternates: { canonical: '/' },
  openGraph: {
    type: 'website',
    siteName: APP_CONFIG.NAME,
    title: `${APP_CONFIG.NAME} — voice replies from your audience`,
    description: SITE_DESCRIPTION,
    url: '/',
  },
  twitter: {
    card: 'summary_large_image',
    title: `${APP_CONFIG.NAME} — voice replies from your audience`,
    description: SITE_DESCRIPTION,
  },
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/favicon.ico', sizes: 'any' },
    ],
    apple: '/icons/icon-192x192.png',
  },
};

/**
 * Root layout for the marketing static site.
 *
 * Unlike apps/web's root layout, there is NO ClientProviders / FirebaseAuth /
 * AuthAdapterScope here — the marketing site is a pure static export with no
 * auth. The chrome is a simple SiteHeader + SiteFooter; next-themes provides
 * the same light/dark token switching as the app (design parity comes from the
 * shared @vox-pop/design-tokens preset, imported once in globals.css).
 */
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={cn(fontSans.variable, fontHeading.variable)} suppressHydrationWarning>
      <body>
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          <div className="flex min-h-dvh flex-col">
            <SiteHeader />
            {/* A plain <div>, NOT <main> — every page component renders its own
                <main>, and nesting them is invalid HTML (two landmarks for
                assistive tech). The flex-grow that pins the footer lives here. */}
            <div className="flex-grow">{children}</div>
            <SiteFooter />
          </div>
        </ThemeProvider>
      </body>
    </html>
  );
}
