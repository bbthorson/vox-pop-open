import AuthenticatedProviders from '@/components/layout/AuthenticatedProviders';

/**
 * Login route. Needs the session-token auth provider — the entire login widget
 * (phone OTP, email magic link, AT Proto OAuth, dev login) reads
 * `useAuth()` to drive sign-in.
 */
export default function LoginLayout({ children }: { children: React.ReactNode }) {
    return <AuthenticatedProviders>{children}</AuthenticatedProviders>;
}
