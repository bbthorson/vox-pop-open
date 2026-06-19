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

export const metadata: Metadata = {
  metadataBase: new URL(APP_CONFIG.BASE_URL),
  title: {
    default: APP_CONFIG.NAME,
    template: `%s | ${APP_CONFIG.NAME}`,
  },
  description: 'The voice of the people. Share your thoughts and listen to others.',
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
            <main className="flex-grow">{children}</main>
            <SiteFooter />
          </div>
        </ThemeProvider>
      </body>
    </html>
  );
}
