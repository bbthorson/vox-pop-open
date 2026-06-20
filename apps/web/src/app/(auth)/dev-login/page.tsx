"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@vox-pop/ui/components/ui/card";
import { Button } from "@vox-pop/ui/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@vox-pop/ui/components/ui/alert";
import { Loader2, AlertCircle, CheckCircle2 } from "lucide-react";
import AuthPageLayout from "@/components/layout/AuthPageLayout";
import { auth } from "@vox-pop/web-auth/lib/firebase/client";
import { signInWithCustomToken } from "firebase/auth";
import { api, ApiError } from '@vox-pop/web-api/client';

export default function DevLoginPage() {
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const router = useRouter();

    const handleDevLogin = async () => {
        setIsLoading(true);
        setError(null);

        try {
            const data = await api.internal.post<{ status: string; customToken?: string }>('/auth/dev-login');

            // Sign in client-side Firebase SDK so auth context is populated
            if (data.customToken && auth) {
                await signInWithCustomToken(auth, data.customToken);
            }

            router.push("/dashboard");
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
