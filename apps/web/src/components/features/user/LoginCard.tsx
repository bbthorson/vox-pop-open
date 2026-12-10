'use client';

import { useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import { Card, CardContent, CardDescription, CardHeader } from '@vox-pop/ui/components/ui/card';
import BlueskyLoginWidget from '@/components/features/user/BlueskyLoginWidget';

export default function LoginCard() {
    const headingRef = useRef<HTMLHeadingElement>(null);
    const searchParams = useSearchParams();
    const isReturning = searchParams.get('redirect') !== null;

    return (
        <Card className="w-full max-w-md border-border/60 shadow-xs">
            <CardHeader className="text-center">
                <h1 ref={headingRef} tabIndex={-1} className="text-3xl sm:text-4xl font-heading font-bold tracking-tight">
                    {isReturning ? 'Welcome back' : 'Sign in'}
                </h1>
                <CardDescription className="text-muted-foreground text-base sm:text-lg">
                    {isReturning ? 'Continue where you left off.' : 'Use your Bluesky handle — or any ATmosphere account.'}
                </CardDescription>
            </CardHeader>
            <CardContent>
                <BlueskyLoginWidget headingRef={headingRef as React.RefObject<HTMLHeadingElement>} />
            </CardContent>
        </Card>
    );
}
