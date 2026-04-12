'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { AlertCircle, RefreshCw } from 'lucide-react';

export default function DashboardError({
    error,
    reset,
}: {
    error: Error & { digest?: string };
    reset: () => void;
}) {
    const router = useRouter();

    useEffect(() => {
        console.error('Dashboard error:', error);
    }, [error]);

    const isAuthError =
        error.message.includes('session cookie') ||
        error.message.includes('auth/') ||
        error.message.includes('kid');

    return (
        <div className="flex min-h-[50vh] flex-col items-center justify-center p-4 text-center space-y-4">
            <div className="h-12 w-12 rounded-full bg-destructive/10 flex items-center justify-center">
                <AlertCircle className="h-6 w-6 text-destructive" />
            </div>
            <h2 className="text-xl font-bold">
                {isAuthError ? 'Session expired' : 'Something went wrong'}
            </h2>
            <p className="text-muted-foreground max-w-md text-sm">
                {isAuthError
                    ? 'Your session has expired. Please sign in again to continue.'
                    : 'We had trouble loading your dashboard. Please try again.'}
            </p>
            <div className="flex gap-3">
                {isAuthError ? (
                    <Button onClick={() => router.push('/login')}>
                        Sign In
                    </Button>
                ) : (
                    <Button onClick={reset}>
                        <RefreshCw className="h-4 w-4 mr-2" />
                        Try Again
                    </Button>
                )}
            </div>
        </div>
    );
}
