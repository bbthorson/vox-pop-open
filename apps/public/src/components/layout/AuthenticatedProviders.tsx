import { AuthAdapterScope } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { getHttpOtpAdapter } from '@vox-pop/web-auth/lib/auth/http-otp-adapter';

/**
 * Provider wrapper for the reply-capture route (`/@handle/promptId`), the one
 * surface in apps/public that authenticates — responders verify a phone via
 * HTTP phone-OTP endpoints before their reply is attributed.
 *
 * Uses the lightweight HTTP-based `AuthPort` adapter so the heavy Firebase SDK chain
 * (~200kB gzipped) is NEVER loaded anywhere in apps/public.
 */
export default function AuthenticatedProviders({ children }: { children: React.ReactNode }) {
    return (
        <AuthAdapterScope adapter={getHttpOtpAdapter()}>
            {children}
        </AuthAdapterScope>
    );
}
