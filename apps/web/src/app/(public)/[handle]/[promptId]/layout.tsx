import AuthenticatedProviders from '@/components/layout/AuthenticatedProviders';

/**
 * Layout for the public prompt page (`/@handle/promptId`). Wraps the page
 * in `AuthenticatedProviders` because the page is a tier-3 client + tier-2
 * web door — the recording flow needs the full auth context (phone OTP,
 * AT Proto OAuth, session cookie, etc.).
 *
 * The sibling profile page (`/@handle`) deliberately does NOT have this
 * wrap so anonymous visitors don't pay the Firebase SDK cost (~200kB) for
 * a pure-read view.
 */
export default function PublicPromptLayout({ children }: { children: React.ReactNode }) {
    return <AuthenticatedProviders>{children}</AuthenticatedProviders>;
}
