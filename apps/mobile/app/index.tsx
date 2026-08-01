import { Redirect } from 'expo-router';
import { ActivityIndicator } from 'react-native';
import { useAuth } from '@/auth/AuthContext';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { View } from '@/tw';

/**
 * Entry gate: wait for the first auth resolution, then route to the tabs
 * (signed in) or the phone-verification screen (signed out).
 */
export default function Index() {
    const { user, initializing } = useAuth();
    // ActivityIndicator takes a color string, not a className, so this is one of
    // the few places that reads the generated palette directly.
    const colors = useThemeColors();

    if (initializing) {
        return (
            <View className="flex-1 items-center justify-center bg-background">
                <ActivityIndicator color={colors.primary} />
            </View>
        );
    }

    // Lands on Inbox, matching the web dashboard's default tab — the first
    // question either surface answers is "who called?".
    return <Redirect href={user ? '/(tabs)/inbox' : '/login'} />;
}
