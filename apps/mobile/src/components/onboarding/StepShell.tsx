import React from 'react';
import { KeyboardAvoidingView, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScrollView, Text, View } from '@/tw';

/**
 * The chrome every onboarding step shares: a heading pair, a scrolling body,
 * and a footer pinned under it.
 *
 * The footer sits OUTSIDE the `ScrollView` rather than at the end of its
 * content. Two of the three steps are forms, and a primary action that scrolls
 * away with the fields is the one thing you cannot afford in a flow whose only
 * job is to be completed — on a small handset with the keyboard up, an inline
 * footer is off-screen exactly when it is needed.
 *
 * `KeyboardAvoidingView` is only doing work on iOS: Android's default
 * `adjustResize` already shrinks the window, and layering `padding` on top of
 * that double-counts the keyboard and pushes the footer up into the fields.
 */
export function StepShell({
    title,
    description,
    children,
    footer,
}: {
    title: string;
    description: string;
    children: React.ReactNode;
    footer: React.ReactNode;
}) {
    const insets = useSafeAreaInsets();

    return (
        <KeyboardAvoidingView
            style={{ flex: 1 }}
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
            <ScrollView
                className="flex-1"
                contentContainerClassName="gap-6 p-6"
                // Without this the first tap while a field has focus is
                // swallowed dismissing the keyboard, so every button in the
                // flow would need two taps.
                keyboardShouldPersistTaps="handled"
            >
                <View className="gap-2">
                    <Text className="text-2xl font-bold text-foreground">{title}</Text>
                    <Text className="text-base text-muted-foreground">{description}</Text>
                </View>
                {children}
            </ScrollView>

            <View
                className="gap-3 border-t border-border px-6 pt-4"
                // The gesture bar / nav bar sits under this, and a primary
                // button flush against it is a mis-tap waiting to happen.
                style={{ paddingBottom: insets.bottom + 16 }}
            >
                {footer}
            </View>
        </KeyboardAvoidingView>
    );
}
