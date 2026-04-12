import { TouchableOpacity, StyleSheet } from 'react-native';
import { Plus } from 'lucide-react-native';
import { useRouter, useSegments } from 'expo-router';
import { useAuth } from '../context/AuthContext';
import { colors } from '../theme';

export default function FloatingActionButton() {
    const router = useRouter();
    const segments = useSegments();
    const { user } = useAuth();

    // Only show on tab screens when logged in
    const isTabScreen = segments[0] === '(tabs)';
    if (!user || !isTabScreen) return null;

    return (
        <TouchableOpacity
            style={styles.fab}
            onPress={() => router.push('/new-prompt')}
            activeOpacity={0.8}
            accessibilityLabel="Create new prompt"
            accessibilityRole="button"
        >
            <Plus size={28} color={colors.white} />
        </TouchableOpacity>
    );
}

const styles = StyleSheet.create({
    fab: {
        position: 'absolute',
        bottom: 90,
        right: 20,
        width: 56,
        height: 56,
        borderRadius: 28,
        backgroundColor: colors.primary,
        justifyContent: 'center',
        alignItems: 'center',
        elevation: 6,
        shadowColor: colors.shadow,
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.25,
        shadowRadius: 4,
    },
});
