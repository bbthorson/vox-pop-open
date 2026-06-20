'use client';

import { useEffect } from 'react';
import { Button } from '@vox-pop/ui/components/ui/button';

export default function Error({
    error,
    reset,
}: {
    error: Error & { digest?: string };
    reset: () => void;
}) {
    useEffect(() => {
        // Log the error to an error reporting service
        console.error(error);
    }, [error]);

    const isChunkError =
        error.message.toLowerCase().includes('loading chunk') ||
        error.message.toLowerCase().includes('undefined is not a function');

    return (
        <div className="flex min-h-[50vh] flex-col items-center justify-center p-4 text-center space-y-4">
            <h2 className="text-2xl font-bold">Something went wrong!</h2>
            <p className="text-muted-foreground max-w-md">
                {isChunkError
                    ? 'A new version of the application is available. Please reload to update.'
                    : 'An unexpected error occurred. Please try again.'}
            </p>
            <Button
                onClick={() => {
                    if (isChunkError) {
                        window.location.reload();
                    } else {
                        reset();
                    }
                }}
            >
                {isChunkError ? 'Reload Page' : 'Try again'}
            </Button>
        </div>
    );
}
