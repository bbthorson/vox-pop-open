"use client";

import { useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@vox-pop/ui/components/ui/card";
import { Button } from "@vox-pop/ui/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@vox-pop/ui/components/ui/alert";
import { Loader2, AlertCircle, CheckCircle2 } from "lucide-react";
import AuthPageLayout from "@/components/layout/AuthPageLayout";
import { api, ApiError } from '@vox-pop/web-api/client';

export default function DevLoginPage() {
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const handleDevLogin = async () => {
        setIsLoading(true);
        setError(null);

        try {
            // The route sets both credentials itself — the HttpOnly `__session`
            // cookie and the readable `vp_browser_token` — exactly as the real
            // AT Protocol callback does. There is no client-side sign-in step
            // left: the custom token it still returns is now unused here.
            await api.internal.post('/auth/dev-login');

            // Hard navigation, not router.push: the adapter reads the browser
            // token cookie once at construction, so the app has to boot fresh
            // for the new session to be picked up.
            window.location.href = "/";
        } catch (err) {
            if (err instanceof ApiError && err.status === 404) {
                setError("Dev login endpoint not found. Are you running with emulators? (NEXT_PUBLIC_USE_FIREBASE_EMULATOR=true)");
            } else {
                setError(err instanceof Error ? err.message : "An unknown error occurred");
            }
            setIsLoading(false);
        }
    };

    return (
        <AuthPageLayout>
            <Card className="w-full max-w-md mx-auto">
                <CardHeader>
                    <CardTitle>Dev Environment Login</CardTitle>
                    <CardDescription>
                        Bypass authentication for local testing. Only works when Firebase Emulators are running.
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
                        <p>This will log you in as a fixed test user:</p>
                        <ul className="list-disc list-inside mt-1 ml-1 text-xs opacity-90">
                            <li>UID: dev-test-user-001</li>
                            <li>Handle: @devtester</li>
                        </ul>
                    </div>

                    <Button
                        className="w-full"
                        onClick={handleDevLogin}
                        disabled={isLoading}
                    >
                        {isLoading ? (
                            <>
                                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                Logging in...
                            </>
                        ) : (
                            <>
                                <CheckCircle2 className="mr-2 h-4 w-4" />
                                Login as Dev User
                            </>
                        )}
                    </Button>
                </CardContent>
            </Card>
        </AuthPageLayout>
    );
}
