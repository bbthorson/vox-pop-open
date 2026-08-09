import { QueryClientProvider } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider } from '@/auth/AuthContext';
import { PushNotificationsGate } from '@/components/PushNotificationsGate';
import { ToastHost } from '@/components/Toast';
import { getDb } from '@/db';
import { useSyncTriggers } from '@/hooks/use-sync';
import { queryClient } from '@/lib/query-client';
import { Pressable, ScrollView, Text, View } from '@/tw';

/**
 * Root provider stack for the app.
 *
 * Order matters. SafeAreaProvider is outermost so the DB-failure screen below —
 * which renders BEFORE the rest of the tree exists — can still read insets;
 * everything else needs the local SQLite DB opened + migrated first (getDb is
 * idempotent and runs migrations on first open) so services can read/write
 * synchronously from their first render. Then React Query (server reads) and
 * the auth context.
 */
export function AppProviders({ children }: { children: React.ReactNode }) {
    return (
        <SafeAreaProvider>
            <DatabaseGate>
                <QueryClientProvider client={queryClient}>
                    <AuthProvider>
                        {/* Renders nothing; mounts the push listeners. Needs the
                            session (registration is per-viewer) and the query
                            client (an arriving voicemail refreshes the inbox),
                            so it sits inside both. */}
                        <PushNotificationsGate />
                        {/* Likewise nothing: mounts the sync triggers, which
                            need the session for the same reason. */}
                        <SyncTriggers />
                        {children}
                    </AuthProvider>
                </QueryClientProvider>
            </DatabaseGate>
            <ToastHost />
        </SafeAreaProvider>
    );
}

/**
 * Installs the sync engine's triggers (foreground / post-write / start-up) for
 * as long as a session exists — see `hooks/use-sync.ts`.
 *
 * A component rather than a hook call in `AppProviders` itself: the hook needs
 * `useAuth`, which only resolves BELOW `AuthProvider`. Renders nothing.
 */
function SyncTriggers(): null {
    useSyncTriggers();
    return null;
}

type DbState = { status: 'opening' } | { status: 'ready' } | { status: 'failed'; error: Error };

/**
 * Opens the local database before rendering anything that reads from it.
 *
 * A failure here is terminal for the app — every screen reads local SQLite — so
 * it gets a real screen rather than the previous behaviour, which left the tree
 * rendering `null` forever with only a console.error. On a device that is an
 * app that launches to a blank screen and no way to learn why.
 */
function DatabaseGate({ children }: { children: React.ReactNode }) {
    const [state, setState] = useState<DbState>({ status: 'opening' });

    const open = useCallback(() => {
        // op-sqlite open() is synchronous (JSI), so this resolves within the
        // effect; the try/catch is what turns a migration failure into a
        // surfaced error instead of a half-initialized DB.
        try {
            getDb();
            setState({ status: 'ready' });
        } catch (err) {
            const error = err instanceof Error ? err : new Error(String(err));
            console.error('[db] failed to open/migrate local database', error);
            setState({ status: 'failed', error });
        }
    }, []);

    useEffect(open, [open]);

    if (state.status === 'opening') return null; // brief; the splash covers it

    if (state.status === 'failed') {
        return (
            <DatabaseErrorScreen
                error={state.error}
                onRetry={() => {
                    setState({ status: 'opening' });
                    open();
                }}
            />
        );
    }

    return <>{children}</>;
}

/**
 * Retry is worth offering because the realistic causes are transient or
 * fixable-in-place: a locked file from a previous process, or a migration that
 * failed against a device left in a bad state by a dev build. The error text is
 * shown verbatim — this screen exists to be screenshotted into a bug report.
 */
function DatabaseErrorScreen({ error, onRetry }: { error: Error; onRetry: () => void }) {
    return (
        <View className="flex-1 bg-background">
            <ScrollView contentContainerClassName="flex-1 justify-center gap-4 p-6">
                <Text className="text-2xl font-bold text-foreground">Couldn&apos;t open local storage</Text>
                <Text className="text-base text-muted-foreground">
                    Your contacts and messages are stored on this device, and that store failed to
                    open. Nothing has been lost — retrying is safe.
                </Text>
                <Text className="rounded-xl border border-border bg-muted p-4 font-mono text-xs text-muted-foreground">
                    {error.message}
                </Text>
                <Pressable
                    accessibilityRole="button"
                    onPress={onRetry}
                    className="items-center rounded-xl bg-primary p-4"
                >
                    <Text className="text-lg font-semibold text-primary-foreground">Try again</Text>
                </Pressable>
            </ScrollView>
        </View>
    );
}
