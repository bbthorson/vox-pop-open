import { View, TextInput, StyleSheet, TouchableOpacity, ViewProps } from 'react-native';
import { Search, X } from 'lucide-react-native';
import { colors, radius, fonts } from '../theme';

interface SearchBarProps extends ViewProps {
    value: string;
    onChangeText: (text: string) => void;
    placeholder?: string;
}

export default function SearchBar({ value, onChangeText, placeholder = 'Search...', style, ...rest }: SearchBarProps) {
    return (
        <View style={[styles.container, style]} {...rest}>
            <Search size={18} color={colors.mutedForeground} style={styles.icon} />
            <TextInput
                style={styles.input}
                value={value}
                onChangeText={onChangeText}
                placeholder={placeholder}
                placeholderTextColor={colors.mutedForeground}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
                accessibilityLabel={placeholder}
            />
            {value.length > 0 && (
                <TouchableOpacity onPress={() => onChangeText('')} style={styles.clear} accessibilityLabel="Clear search" accessibilityRole="button">
                    <X size={16} color={colors.mutedForeground} />
                </TouchableOpacity>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: colors.secondary,
        borderRadius: radius.md,
        marginHorizontal: 16,
        marginVertical: 8,
        paddingHorizontal: 12,
        height: 42,
    },
    icon: { marginRight: 8 },
    input: {
        flex: 1,
        fontSize: fonts.sm,
        color: colors.foreground,
        paddingVertical: 0,
    },
    clear: { padding: 4 },
});
