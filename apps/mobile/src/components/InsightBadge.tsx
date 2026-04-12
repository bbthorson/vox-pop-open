import { View, Text, StyleSheet } from 'react-native';
import { colors, fonts, radius } from '../theme';

type Variant = 'default' | 'positive' | 'negative' | 'neutral';

const variantColors: Record<Variant, { bg: string; text: string }> = {
    default: { bg: colors.secondary, text: colors.foreground },
    positive: { bg: '#ECFDF5', text: '#059669' },
    negative: { bg: '#FEF2F2', text: colors.destructive },
    neutral: { bg: colors.secondary, text: colors.mutedForeground },
};

interface InsightBadgeProps {
    label: string;
    variant?: Variant;
}

export default function InsightBadge({ label, variant = 'default' }: InsightBadgeProps) {
    const style = variantColors[variant];
    return (
        <View style={[styles.badge, { backgroundColor: style.bg }]}>
            <Text style={[styles.text, { color: style.text }]}>{label}</Text>
        </View>
    );
}

const styles = StyleSheet.create({
    badge: {
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: radius.full,
    },
    text: {
        fontSize: fonts.xs,
        fontWeight: '600',
    },
});
