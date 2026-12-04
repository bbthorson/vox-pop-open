import './globals.css';
import { Rubik, Arvo } from 'next/font/google';
import { ThemeProvider } from 'next-themes';

import { cn } from '@vox-pop/ui/lib/utils';
import ClientProviders from '@/components/layout/ClientProviders';
import { AuthAdapterScope } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import AppLayout from '@/components/layout/AppLayout';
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

// Browser-chrome color — shown in mobile address bars and PWA splash.
// Sources of truth: brand.ts (hex) and manifest.json. Keep the three aligned.
export const viewport: Viewport = {
  themeColor: [
    // `theme-color` is read by the browser chrome before any stylesheet loads,
    // so a CSS variable cannot resolve here. Mirrors BRAND_COLORS.primary /
    // .bgDark, which brand.test.ts holds to the tokens.
    // eslint-disable-next-line vox-pop/no-hardcoded-colors
    { media: '(prefers-color-scheme: light)', color: '#d13610' },
    // eslint-disable-next-line vox-pop/no-hardcoded-colors
    { media: '(prefers-color-scheme: dark)', color: '#14110f' },
  ],
};

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_BASE_URL || 'http://localhost:3000'),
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
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'Vox Pop',
  },
};

/**
 * The root layout for the entire application.
 * This component wraps all pages and provides a consistent layout and structure.
 * It mounts the root `AuthAdapterScope` (defaulting to the signed-out stub
 * adapter); authenticated route groups inject the session-token adapter below
 * it via `AuthenticatedProviders`.
 *
 * @param {{ children: React.ReactNode }} props - The props for the component.
 * @returns {React.ReactElement} The root layout component.
 */
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={cn(fontSans.variable, fontHeading.variable)} suppressHydrationWarning>
      <body>
        {/* A plain div, NOT a <main>. Every layout below supplies its own
            `<main id="main-content">` (AppLayout, AdminChrome), and a <main>
            here nested one inside the other: two main landmarks on every page,
            the inner one invalid HTML, confusing screen readers. */}
        <div>
          {/* The ClientProviders component wraps the app with the global,
              auth-agnostic providers:
              - ServiceWorkerRegister (PWA)
              - QueryProvider (React Query)
              - TooltipProvider, MotionProviderMax (UI plumbing)
              - ErrorBoundary (Global error handling)
              - Toaster (Toast notifications)
              Auth (and NotificationManager) live in AuthenticatedProviders.
          */}
          <ClientProviders>
            {/* Pinned to light rather than following the OS.

                apps/public cannot follow `prefers-color-scheme` at all — it is
                Astro with no theme script, and its body hardcodes
                `theme-editorial` — so `enableSystem` here meant the dashboard
                went dark on a dark-mode machine while every public page stayed
                on warm paper. That is a product inconsistency, not a feature:
                the two surfaces are meant to differ by REGISTER (workspace vs
                editorial density and character), not by light vs dark.

                The `.dark` and `.dark .theme-editorial` registers in
                tokens.css stay defined and correct — this is a default, not a
                removal. Flip both props back when a real user-facing theme
                toggle ships and apps/public grows the matching script. */}
            <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false} disableTransitionOnChange>
              {/* Root AuthPort scope — defaults to the signed-out stub
                  adapter, so anonymous routes load no auth adapter.
                  Authenticated layouts override it with the session-token
                  adapter via AuthenticatedProviders. This root mount is what survives
                  cross-route-group navigation (Step 6 of the auth
                  finalization). */}
              <AuthAdapterScope>
                <AppLayout>
                  {children}
                </AppLayout>
              </AuthAdapterScope>
            </ThemeProvider>
          </ClientProviders>
        </div>
      </body>
    </html>
  );
}
