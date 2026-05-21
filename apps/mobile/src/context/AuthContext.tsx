import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import auth, { FirebaseAuthTypes } from '@react-native-firebase/auth';
import { useRouter, useSegments } from 'expo-router';
import { notificationService } from '../services/notifications';
import { apiClient } from '../lib/api-client';

interface AuthContextType {
    user: FirebaseAuthTypes.User | null;
    loading: boolean;
    needsOnboarding: boolean;
    completeOnboarding: () => void;
    signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
    const [user, setUser] = useState<FirebaseAuthTypes.User | null>(null);
    const [loading, setLoading] = useState(true);
    const [needsOnboarding, setNeedsOnboarding] = useState(false);
    const router = useRouter();
    const segments = useSegments();

    useEffect(() => {
        const unsubscribe = auth().onAuthStateChanged(async (currentUser) => {
            setUser(currentUser);

            if (currentUser) {
                // Check if user has completed onboarding
                try {
                    const profile = await apiClient.getData<{ handle?: string }>('/users/me');
                    setNeedsOnboarding(!profile.handle);
                } catch {
                    // 404 = no profile yet, needs onboarding
                    setNeedsOnboarding(true);
                }
                notificationService.registerForPushNotifications();
            } else {
                setNeedsOnboarding(false);
            }

            setLoading(false);
        });
        return unsubscribe;
    }, []);

    useEffect(() => {
        if (loading) return;

        const firstSegment = segments[0] ?? '';
        const inLogin = firstSegment === 'login';
        const inOnboard = firstSegment === 'onboard';
        const inPublicPrompt = firstSegment === 'p';

        if (!user && !inLogin && !inPublicPrompt) {
            router.replace('/login');
        } else if (user && needsOnboarding && !inOnboard) {
            router.replace('/onboard');
        } else if (user && !needsOnboarding && (inLogin || inOnboard)) {
            router.replace('/(tabs)/inbox');
        }
    }, [user, loading, needsOnboarding, segments]);

    const completeOnboarding = useCallback(() => {
        setNeedsOnboarding(false);
    }, []);

    const handleSignOut = async () => {
        await notificationService.unregisterPushNotifications();
        await auth().signOut();
    };

    return (
        <AuthContext.Provider
            value={{
                user,
                loading,
                needsOnboarding,
                completeOnboarding,
                signOut: handleSignOut,
            }}
        >
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth() {
    const context = useContext(AuthContext);
    if (context === undefined) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
}
