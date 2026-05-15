import AuthenticatedProviders from '@/components/layout/AuthenticatedProviders';

/**
 * Wrapper for auth-related public flows (today: `auth/link-phone`). These
 * pages use `useAuth()` for credential operations (phone linking, etc.) so
 * the Firebase provider must be live.
 */
export default function PublicAuthLayout({ children }: { children: React.ReactNode }) {
    return <AuthenticatedProviders>{children}</AuthenticatedProviders>;
}
