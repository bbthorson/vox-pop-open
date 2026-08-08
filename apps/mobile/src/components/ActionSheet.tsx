import React from 'react';
import { Modal } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check } from 'lucide-react-native';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Pressable, ScrollView, Text, View } from '@/tw';

export interface ActionSheetItem {
    /** Stable identity. For a picker this is the option value. */
    key: string;
    label: string;
    /** Rendered at the leading edge. Give lucide icons an explicit `color`. */
    icon?: React.ReactNode;
    /** Renders in the destructive token and is announced as such. */
    destructive?: boolean;
    disabled?: boolean;
    /** Shows a trailing check. Set by {@link SheetPicker}; rarely set by hand. */
    selected?: boolean;
    onPress: () => void;
}

export interface ActionSheetProps {
    visible: boolean;
    onClose: () => void;
    /** Optional heading above the items. */
    title?: string;
    items: ActionSheetItem[];
}

/**
 * The replacement for `packages/ui`'s `dropdown-menu`.
 *
 * A dropdown anchors a floating panel to the element that opened it, which is
 * a pointer idiom: it assumes a cursor that arrived from somewhere and a hand
 * that is not covering the anchor. On a phone the anchor is under a thumb and
 * the panel would open into it. So the same menu contents arrive from the
 * bottom of the screen instead, within thumb reach and out from under the
 * finger.
 *
 * Consequently there is **no anchor prop and no placement logic** — the two
 * things a dropdown API is mostly made of. Callers own the open state and pass
 * items; that is the whole surface.
 */
export function ActionSheet({ visible, onClose, title, items }: ActionSheetProps) {
    const insets = useSafeAreaInsets();
    const colors = useThemeColors();

    return (
        <Modal
            visible={visible}
            transparent
            animationType="slide"
            // Android's hardware back must close the sheet, not the screen
            // behind it. Without this the sheet stays up and the user leaves
            // the route underneath it.
            onRequestClose={onClose}
            statusBarTranslucent
        >
            {/* Scrim. Tapping outside dismisses, matching a dropdown's
                click-away and the platform convention for a modal sheet. */}
            <Pressable
                accessibilityRole="button"
                accessibilityLabel="Dismiss"
                onPress={onClose}
                className="flex-1 justify-end bg-overlay/50"
            >
                {/* An inner Pressable with no handler swallows taps that land
                    on the sheet itself, so pressing an item's padding does not
                    fall through to the scrim and close it. */}
                <Pressable
                    accessibilityViewIsModal
                    className="rounded-t-2xl border-t border-border bg-popover"
                    style={{ paddingBottom: insets.bottom + 8 }}
                >
                    {/* Grabber. Purely an affordance — it signals "this pulls
                        down" even though dismissal is by tap. */}
                    <View className="items-center py-3">
                        <View className="h-1 w-10 rounded-full bg-muted-foreground/40" />
                    </View>

                    {title != null && (
                        <Text className="px-5 pb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                            {title}
                        </Text>
                    )}

                    <ScrollView
                        // Bounded so a long option list scrolls instead of
                        // growing past the top of the screen.
                        className="max-h-96"
                        contentContainerClassName="pb-2"
                    >
                        {items.map((item) => (
                            <Pressable
                                key={item.key}
                                accessibilityRole="button"
                                accessibilityState={{
                                    disabled: item.disabled === true,
                                    selected: item.selected === true,
                                }}
                                disabled={item.disabled}
                                onPress={() => {
                                    // Close first so the sheet is not still
                                    // animating out while the handler
                                    // navigates or opens another sheet.
                                    onClose();
                                    item.onPress();
                                }}
                                className={cn(
                                    'flex-row items-center gap-3 px-5 py-4 active:bg-accent/10',
                                    item.disabled === true && 'opacity-50',
                                )}
                            >
                                {item.icon}
                                <Text
                                    className={cn(
                                        'flex-1 text-base',
                                        item.destructive === true
                                            ? 'text-destructive'
                                            : 'text-popover-foreground',
                                    )}
                                >
                                    {item.label}
                                </Text>
                                {item.selected === true && (
                                    <Check size={18} color={colors.primary} />
                                )}
                            </Pressable>
                        ))}
                    </ScrollView>
                </Pressable>
            </Pressable>
        </Modal>
    );
}
