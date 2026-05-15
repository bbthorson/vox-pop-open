import AuthenticatedProviders from '@/components/layout/AuthenticatedProviders';

/**
 * Dev login route — same widget as production login. Needs the Firebase auth
 * provider for `signInWithCustomToken` after the dev-login endpoint mints a
 * token.
 */
export default function DevLoginLayout({ children }: { children: React.ReactNode }) {
    return <AuthenticatedProviders>{children}</AuthenticatedProviders>;
}
