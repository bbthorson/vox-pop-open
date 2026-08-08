import { AuthAdapterScope } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { getHttpOtpAdapter } from '@vox-pop/web-auth/lib/auth/http-otp-adapter';

/**
 * Provider wrapper for the reply-capture route (`/@handle/promptId`), the one
 * surface in apps/public that authenticates — responders verify a phone via
 * HTTP phone-OTP endpoints before their reply is attributed.
 *
 * Uses the lightweight HTTP-based `AuthPort` adapter so the heavy Firebase SDK chain
 * (~200kB gzipped) is NEVER loaded anywhere in apps/public.
 *
 * ## Mount it INSIDE the island, not around the route
 *
 * This is rendered by `PublicPrompt` itself, not by the `.astro` page or by
 * `ClientProviders`. Every Astro `client:*` directive mounts its own React
 * root, so a provider placed around `<PublicPrompt client:load />` is a
 * *sibling* root — React context does not cross that boundary. `MotionProviderMax`
 * is mounted inside `PublicPrompt` for exactly the same reason; see the long
 * note there.
 *
 * Getting this wrong is silent rather than loud: `useAuthAdapter()` falls back
 * to the context default (`stubAuthAdapter`), whose `signIn()` returns
 * `not-signed-in` without making any network call. That is precisely how the
 * OTP send path broke — this component was left orphaned when the Astro
 * migration (#791) replaced the Next route group whose `layout.tsx` used to
 * wrap it, so no adapter was mounted on the prompt page at all and no request
 * ever reached `/auth/otp/send`.
 */
export default function AuthenticatedProviders({ children }: { children: React.ReactNode }) {
    return (
        <AuthAdapterScope adapter={getHttpOtpAdapter()}>
            {children}
        </AuthAdapterScope>
    );
}
