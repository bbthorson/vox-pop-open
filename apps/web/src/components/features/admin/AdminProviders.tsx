'use client';

import { AuthAdapterScope } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { getSessionTokenAdapter } from '@vox-pop/web-auth/lib/auth/session-token-adapter';

/**
 * The console's auth scope, so its client components (the Ops buttons) get a
 * real `useAuthenticatedApi()` rather than the root stub.
 *
 * Not `AuthenticatedProviders`: that also mounts the creator dashboard's
 * push-notification manager, which has no business on the console. A client
 * component because the adapter is a browser singleton and cannot cross the
 * RSC boundary as a prop.
 */
export function AdminProviders({ children }: { children: React.ReactNode }) {
    return <AuthAdapterScope adapter={getSessionTokenAdapter()}>{children}</AuthAdapterScope>;
}
