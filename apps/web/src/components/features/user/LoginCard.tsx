'use client';

import { useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import LoginWidget from '@/components/features/user/LoginWidget';

export default function LoginCard() {
    const headingRef = useRef<HTMLHeadingElement>(null);
    const searchParams = useSearchParams();
    const isReturning = searchParams.get('redirect') !== null;

    return (
        <Card className="w-full max-w-md sm:max-w-lg shadow-xl">
            <CardHeader className="text-center">
                <h1 ref={headingRef} tabIndex={-1} className="text-3xl sm:text-4xl font-bold tracking-tight">
                    {isReturning ? 'Welcome back' : 'Sign in'}
                </h1>
                <CardDescription className="text-muted-foreground text-base sm:text-lg">
                    {isReturning ? 'Sign in to continue where you left off.' : 'Enter your phone number or email to get started.'}
                </CardDescription>
            </CardHeader>
            <CardContent>
                <LoginWidget headingRef={headingRef as React.RefObject<HTMLHeadingElement>} />
            </CardContent>
        </Card>
    );
}
