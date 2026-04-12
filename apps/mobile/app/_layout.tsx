import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '../src/lib/query-client';
import { AuthProvider } from '../src/context/AuthContext';
import { ErrorBoundary } from '../src/components/ErrorBoundary';
import FloatingActionButton from '../src/components/FloatingActionButton';

export default function RootLayout() {
    return (
        <ErrorBoundary>
            <QueryClientProvider client={queryClient}>
            <AuthProvider>
                <Stack>
                    <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
                    <Stack.Screen name="login" options={{ headerShown: false, presentation: 'modal' }} />
                    <Stack.Screen name="onboard" options={{ headerShown: false, gestureEnabled: false }} />
                    <Stack.Screen name="settings" options={{ title: 'Settings', presentation: 'modal' }} />
                    <Stack.Screen name="new-prompt" options={{ title: 'New Prompt', presentation: 'modal' }} />
                    <Stack.Screen name="people/[id]" options={{ title: 'Profile' }} />
                    <Stack.Screen name="prompts/[id]" options={{ title: 'Replies' }} />
                    <Stack.Screen name="replies/[id]" options={{ title: 'Reply' }} />
                    <Stack.Screen name="p/[handle]/[promptId]" options={{ headerShown: false }} />
                </Stack>
                <FloatingActionButton />
                <StatusBar style="auto" />
            </AuthProvider>
            </QueryClientProvider>
        </ErrorBoundary>
    );
}
