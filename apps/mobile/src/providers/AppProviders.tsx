import { QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider } from '@/auth/AuthContext';
import { getDb } from '@/db';
import { queryClient } from '@/lib/query-client';

/**
 * Root provider stack for the app.
 *
 * Order matters: the local SQLite DB is opened + migrated ONCE here (getDb is
 * idempotent and runs migrations on first open) before any screen renders, so
 * services can read/write synchronously. Then React Query (server reads),
 * SafeArea, and the Firebase phone-auth context.
 */
export function AppProviders({ children }: { children: React.ReactNode }) {
    const [dbReady, setDbReady] = useState(false);

    useEffect(() => {
        // op-sqlite open() is synchronous (JSI); guarded so a migration failure
        // surfaces instead of rendering against a half-initialized DB.
        try {
            getDb();
            setDbReady(true);
        } catch (err) {
            console.error('[db] failed to open/migrate local database', err);
        }
    }, []);

    if (!dbReady) return null; // brief; splash stays up until the DB is ready

    return (
        <SafeAreaProvider>
            <QueryClientProvider client={queryClient}>
                <AuthProvider>{children}</AuthProvider>
            </QueryClientProvider>
        </SafeAreaProvider>
    );
}
