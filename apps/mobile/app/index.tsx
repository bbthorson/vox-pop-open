import { Redirect } from 'expo-router';
import { useAuth } from '../src/context/AuthContext';
import { View, ActivityIndicator } from 'react-native';
import { colors } from '../src/theme';

export default function Index() {
    const { user, loading, needsOnboarding } = useAuth();

    if (loading) {
        return (
            <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.background }}>
                <ActivityIndicator size="large" color={colors.primary} />
            </View>
        );
    }

    if (!user) return <Redirect href="/login" />;
    if (needsOnboarding) return <Redirect href="/onboard" />;
    return <Redirect href="/(tabs)/inbox" />;
}
