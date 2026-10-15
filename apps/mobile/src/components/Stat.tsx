import { Text, View } from '@/tw';

export interface StatProps {
    label: string;
    /** `null` renders an em dash — "unknown", which is not the same claim as 0. */
    value: string | number | null;
    hint?: string;
    testID?: string;
}

/**
 * Port of `packages/ui/src/components/ui/stat.tsx`: one number with its label.
 * Same rule as web — an unknown value is a dash, never "0".
 */
export function Stat({ label, value, hint, testID }: StatProps) {
    const unknown = value === null || value === undefined;
    return (
        <View className="flex-1 rounded-lg border border-border p-3" testID={testID}>
            <Text className="text-xs text-muted-foreground">{label}</Text>
            <Text
                className="mt-1 text-2xl font-semibold text-foreground"
                accessibilityLabel={unknown ? `${label} unknown` : `${label} ${value}`}
            >
                {unknown ? '—' : value}
            </Text>
            {hint ? <Text className="mt-1 text-xs text-muted-foreground">{hint}</Text> : null}
        </View>
    );
}
