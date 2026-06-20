import './globals.css';
import { Rubik, Arvo } from 'next/font/google';
import { ThemeProvider } from 'next-themes';

import { cn } from '@vox-pop/ui/lib/utils';
import { AuthAdapterScope } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import ClientProviders from '@/components/layout/ClientProviders';
import PublicShell from '@/components/layout/PublicShell';
import type { Metadata, Viewport } from 'next';

const fontSans = Rubik({
  subsets: ['latin'],
  variable: '--font-rubik',
});

const fontHeading = Arvo({
  subsets: ['latin'],
  variable: '--font-arvo',
  weight: ['400', '700'],
});

// Browser-chrome color — shown in mobile address bars. Keep aligned with
// brand.ts and manifest.json.
export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#F65831' },
    { media: '(prefers-color-scheme: dark)', color: '#0A0F1A' },
  ],
};

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_BASE_URL || 'http://localhost:3002'),
  title: {
    default: 'Vox Pop',
    template: '%s | Vox Pop',
  },
  description: 'The voice of the people. Share your thoughts and listen to others.',
  manifest: '/manifest.json',
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/favicon.ico', sizes: 'any' },
    ],
    apple: '/icons/icon-192x192.png',
  },
};

/**
 * Root layout for the public capture surface (apps/public). Anonymous-first:
 * the root AuthAdapterScope defaults to the Firebase-free stub adapter, so
 * profile reads stay SDK-free. The reply-capture route opts into the Firebase
 * adapter via its own AuthenticatedProviders wrap. See specs/apps-public-split.md.
 */
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={cn(fontSans.variable, fontHeading.variable)} suppressHydrationWarning>
      <body>
        <ClientProviders>
          <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
            <AuthAdapterScope>
              <PublicShell>
                {children}
              </PublicShell>
            </AuthAdapterScope>
          </ThemeProvider>
        </ClientProviders>
      </body>
    </html>
  );
}
