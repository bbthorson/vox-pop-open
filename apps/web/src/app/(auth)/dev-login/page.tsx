"use client";

import { useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@vox-pop/ui/components/ui/card";
import { Button } from "@vox-pop/ui/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@vox-pop/ui/components/ui/alert";
import { Loader2, AlertCircle, CheckCircle2 } from "lucide-react";
import AuthPageLayout from "@/components/layout/AuthPageLayout";
import { api, ApiError } from '@vox-pop/bff-client/client';

/**
 * The two seeded fixtures, and why there are two: a paid gate has a free path
 * and a pro path, and testing only one of them is how an upsell regression
 * ships. Mirrors `DEV_USERS` in the route and the seed script.
 */
const DEV_USERS = [
    { key: 'free', uid: 'dev-test-user-001', handle: '@devtester.test', label: 'Login as Dev User', tier: 'free' },
    { key: 'pro', uid: 'dev-pro-user-001', handle: '@devpro.test', label: 'Login as Creator Pro', tier: 'creator_pro' },
] as const;

export default function DevLoginPage() {
    const [loadingKey, setLoadingKey] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const isLoading = loadingKey !== null;

    const handleDevLogin = async (as: string) => {
        setLoadingKey(as);
        setError(null);

        try {
            // The route sets both credentials itself — the readable `__session`
            // cookie and the HttpOnly `vp_refresh` — through the same code path
            // as the real AT Protocol callback. There is no client-side sign-in
            // step left.
            await api.internal.post('/auth/dev-login', { as });

            // Hard navigation, not router.push: the adapter reads the session
            // cookie once at construction, so the app has to boot fresh for the
            // new session to be picked up.
            // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- see above
            window.location.assign("/");
        } catch (err) {
            if (err instanceof ApiError && err.status === 404) {
                setError("Dev login endpoint not found. Is dev-login enabled? (NEXT_PUBLIC_DEV_LOGIN=true)");
            } else {
                setError(err instanceof Error ? err.message : "An unknown error occurred");
            }
            setLoadingKey(null);
        }
    };

    return (
        <AuthPageLayout>
            <Card className="w-full max-w-md mx-auto">
                <CardHeader>
                    <CardTitle>Dev Environment Login</CardTitle>
                    <CardDescription>
                        Bypass authentication for local testing. Only works in development with NEXT_PUBLIC_DEV_LOGIN=true.
                    </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                    {error && (
                        <Alert variant="destructive">
                            <AlertCircle className="h-4 w-4" />
                            <AlertTitle>Error</AlertTitle>
                            <AlertDescription>{error}</AlertDescription>
                        </Alert>
                    )}

                    <div className="bg-warning/10 border border-warning/30 p-3 rounded-md text-sm text-warning">
                        <p className="font-medium">Note:</p>
                        <p>Sign in as one of the seeded fixtures. Pick the tier you need to test:</p>
                        <ul className="list-disc list-inside mt-1 ml-1 text-xs opacity-90">
                            {DEV_USERS.map((u) => (
                                <li key={u.key}>
                                    {u.uid} · {u.handle} · tier: {u.tier}
                                </li>
                            ))}
                        </ul>
                    </div>

                    {DEV_USERS.map((u) => (
                        <Button
                            key={u.key}
                            className="w-full"
                            variant={u.key === 'free' ? 'default' : 'outline'}
                            onClick={() => handleDevLogin(u.key)}
                            disabled={isLoading}
                        >
                            {loadingKey === u.key ? (
                                <>
                                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                    Logging in...
                                </>
                            ) : (
                                <>
                                    <CheckCircle2 className="mr-2 h-4 w-4" />
                                    {u.label}
                                </>
                            )}
                        </Button>
                    ))}
                </CardContent>
            </Card>
        </AuthPageLayout>
    );
}
