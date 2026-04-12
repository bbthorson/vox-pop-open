import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { LucideIcon } from 'lucide-react-native';
import { colors, radius, fonts, spacing } from '../theme';

interface EmptyStateProps {
    icon?: LucideIcon;
    title: string;
    description: string;
    action?: {
        label: string;
        onPress: () => void;
    };
}

export default function EmptyState({ icon: Icon, title, description, action }: EmptyStateProps) {
    return (
        <View style={styles.container}>
            {Icon && (
                <View style={styles.iconCircle}>
                    <Icon size={32} color={colors.primary} strokeWidth={1.5} />
                </View>
            )}
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.description}>{description}</Text>
            {action && (
                <TouchableOpacity style={styles.actionButton} onPress={action.onPress} accessibilityLabel={action.label} accessibilityRole="button">
                    <Text style={styles.actionText}>{action.label}</Text>
                </TouchableOpacity>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        alignItems: 'center',
        justifyContent: 'center',
        paddingVertical: 48,
        paddingHorizontal: spacing.lg,
    },
    iconCircle: {
        width: 72,
        height: 72,
        borderRadius: 36,
        backgroundColor: colors.highlight,
        alignItems: 'center',
        justifyContent: 'center',
        marginBottom: spacing.md,
    },
    title: {
        fontSize: fonts.lg,
        fontWeight: '600',
        color: colors.foreground,
        marginBottom: spacing.xs,
        textAlign: 'center',
    },
    description: {
        fontSize: fonts.sm,
        color: colors.mutedForeground,
        textAlign: 'center',
        maxWidth: 280,
        lineHeight: 20,
    },
    actionButton: {
        marginTop: spacing.md,
        paddingHorizontal: 20,
        paddingVertical: 10,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: radius.md,
    },
    actionText: {
        fontSize: fonts.sm,
        fontWeight: '600',
        color: colors.primary,
    },
});
