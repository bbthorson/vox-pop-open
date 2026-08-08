import AuthenticatedProviders from '@/components/layout/AuthenticatedProviders';

/**
 * Dev login route — same widget as production login.
 *
 * Still wrapped in `AuthenticatedProviders` so the page can read auth state,
 * though no longer to run `signInWithCustomToken`: the dev-login endpoint sets
 * the credential cookies server-side, exactly as the real login callback does.
 */
export default function DevLoginLayout({ children }: { children: React.ReactNode }) {
    return <AuthenticatedProviders>{children}</AuthenticatedProviders>;
}
