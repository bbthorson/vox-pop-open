'use client';

import { useEffect, useState } from 'react';
import { auth } from '@vox-pop/web-auth/lib/firebase/client';
import { signInWithCustomToken, signOut } from 'firebase/auth';
import { Loader2, AlertCircle } from 'lucide-react';
import AuthPageLayout from '@/components/layout/AuthPageLayout';

/**
 * Completion page for the AT Protocol login flow.
 *
 * The callback route sets a short-lived `__atproto_pending_token` cookie,
 * then redirects here. On mount we:
 *   1. Fetch the token from GET /api/v1/atproto/consume-token (clears cookie)
 *   2. Call signInWithCustomToken — Firebase onIdTokenChanged fires in the
 *      adapter and syncs the __session cookie via SessionSync
 *   3. Explicitly POST /api/v1/auth/session to guarantee the cookie is set
 *      before the hard redirect (same pattern as BlueskyLoginWidget)
 *   4. window.location.href = '/dashboard'
 */
export default function CompleteAtprotoLoginPage() {
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;

        async function completeLogin() {
            try {
                // 1. Consume the pending token (one-shot — clears the cookie)
                const res = await fetch('/api/v1/atproto/consume-token');
                if (!res.ok) {
                    window.location.href = '/login?error=atproto_token_missing';
                    return;
                }
                // Standard success envelope: `{ success: true, data: { customToken } }`.
                // Guard the shape defensively — a malformed 200 shouldn't crash
                // the flow with a cryptic TypeError; the catch below signs out.
                const body = await res.json().catch(() => ({})) as { data?: { customToken?: string } };
                const customToken = body?.data?.customToken;
                if (!customToken) {
                    throw new Error('Custom token missing from consume-token response');
                }

                if (!auth) {
                    throw new Error('Firebase auth not initialised');
                }

                // 2. Sign in with the custom token
                const credential = await signInWithCustomToken(auth, customToken);

                // 3. Explicitly sync the session cookie before navigating.
                //    The adapter's SessionSync is fire-and-forget; calling it
                //    explicitly here guarantees the cookie exists when the
                //    server-rendered dashboard RSC runs.
                const idToken = await credential.user.getIdToken();
                await fetch('/api/v1/auth/session', {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${idToken}` },
                });

                if (!cancelled) {
                    // 4. Hard redirect — guarantees the __session cookie is
                    //    picked up by the server, same as BlueskyLoginWidget.
                    window.location.href = '/';
                }
            } catch (err) {
                // Sign out client-side so a partial Firebase sign-in doesn't
                // leave the user in a broken auth state (signed in client-side
                // but no __session cookie on the server).
                if (auth) {
                    try {
                        await signOut(auth);
                    } catch {
                        // best-effort — don't block the error redirect
                    }
                }
                if (!cancelled) {
                    const message = err instanceof Error ? err.message : 'Sign-in failed';
                    setError(message);
                    setTimeout(() => {
                        window.location.href = '/login?error=atproto_signin_failed';
                    }, 2000);
                }
            }
        }

        void completeLogin();
        return () => {
            cancelled = true;
        };
    }, []);

    if (error) {
        return (
            <AuthPageLayout>
                <div className="flex flex-col items-center gap-3 text-center">
                    <AlertCircle className="h-10 w-10 text-destructive" />
                    <p className="text-sm text-muted-foreground">Sign-in failed. Redirecting…</p>
                </div>
            </AuthPageLayout>
        );
    }

    return (
        <AuthPageLayout>
            <div className="flex flex-col items-center gap-3 text-center">
                <Loader2 className="h-10 w-10 animate-spin text-primary" />
                <p className="text-sm text-muted-foreground">Signing you in…</p>
            </div>
        </AuthPageLayout>
    );
}
