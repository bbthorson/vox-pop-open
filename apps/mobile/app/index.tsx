import { Redirect } from 'expo-router';
import { ActivityIndicator, View } from 'react-native';
import { useAuth } from '@/auth/AuthContext';
import { colors } from '@/theme';

/**
 * Entry gate: wait for the first auth resolution, then route to the tabs
 * (signed in) or the phone-verification screen (signed out).
 */
export default function Index() {
    const { user, initializing } = useAuth();

    if (initializing) {
        return (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }}>
                <ActivityIndicator color={colors.primary} />
            </View>
        );
    }

    return <Redirect href={user ? '/(tabs)/contacts' : '/login'} />;
}
