import React from 'react';
import { Modal } from 'react-native';
import { AlertTriangle } from 'lucide-react-native';
import { Button } from '@/components/Button';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Pressable, Text, View } from '@/tw';

export interface ConfirmDialogProps {
    visible: boolean;
    /** Dismissal — the scrim, Android back, and the cancel button all call this. */
    onCancel: () => void;
    onConfirm: () => void;
    title: string;
    /** What the user is agreeing to. Say what is lost, not that it is important. */
    description: string;
    confirmLabel: string;
    cancelLabel?: string;
    /** Destructive tone: red confirm button and a warning glyph above the title. */
    destructive?: boolean;
    isLoading?: boolean;
    testID?: string;
}

/**
 * The replacement for `packages/ui`'s `dialog` in its confirmation role — the
 * modal apps/web puts in front of "Delete account".
 *
 * **Why not `ActionSheet`, and why not `Alert.alert`.** A sheet is a menu: it
 * offers choices of equal weight from the bottom of the screen, and it has
 * nowhere to put the paragraph explaining what is about to be lost. React
 * Native's `Alert` does have that paragraph, but it renders in the OS's own
 * chrome — unthemed, untestable, and on Android capped at a button layout that
 * puts the destructive action wherever the platform likes. A confirmation that
 * needs to be *read* before it is answered is a centred, themed dialog.
 *
 * Deliberately narrower than web's `Dialog`: no `DialogTrigger`, no
 * composition parts. Every use here is title + prose + two buttons, so the
 * component takes those and owns its own layout. The caller owns `visible`.
 */
export function ConfirmDialog({
    visible,
    onCancel,
    onConfirm,
    title,
    description,
    confirmLabel,
    cancelLabel = 'Cancel',
    destructive = false,
    isLoading = false,
    testID,
}: ConfirmDialogProps) {
    const colors = useThemeColors();

    return (
        <Modal
            visible={visible}
            transparent
            animationType="fade"
            // Android's hardware back must dismiss the dialog rather than the
            // screen behind it — same reason `ActionSheet` sets this.
            onRequestClose={onCancel}
            statusBarTranslucent
        >
            {/* Scrim. Tapping outside cancels, matching web's click-away. A
                dismissal is never the confirmation. */}
            <Pressable
                accessibilityRole="button"
                accessibilityLabel="Dismiss"
                onPress={onCancel}
                className="flex-1 items-center justify-center bg-overlay/50 p-6"
            >
                {/* Swallows taps landing on the card so pressing its padding
                    does not fall through to the scrim and close it. */}
                <Pressable
                    accessibilityViewIsModal
                    className="w-full max-w-sm gap-4 rounded-2xl border border-border bg-popover p-6"
                    testID={testID}
                >
                    {destructive ? (
                        <View className="mx-auto items-center justify-center rounded-full bg-destructive/10 p-3">
                            <AlertTriangle color={colors.destructive} size={24} />
                        </View>
                    ) : null}

                    <View className="gap-2">
                        <Text className="text-center text-base font-semibold text-popover-foreground">
                            {title}
                        </Text>
                        <Text className="text-center text-sm text-muted-foreground">
                            {description}
                        </Text>
                    </View>

                    {/* Stacked, confirm first-read but cancel reachable: on a
                        handset the two sit under the thumb either way, so the
                        ordering that matters is the one the eye reads. */}
                    <View className="gap-2">
                        <Button
                            variant={destructive ? 'destructive' : 'default'}
                            onPress={onConfirm}
                            isLoading={isLoading}
                            testID={testID ? `${testID}-confirm` : undefined}
                        >
                            {confirmLabel}
                        </Button>
                        <Button
                            variant="ghost"
                            onPress={onCancel}
                            disabled={isLoading}
                            testID={testID ? `${testID}-cancel` : undefined}
                        >
                            {cancelLabel}
                        </Button>
                    </View>
                </Pressable>
            </Pressable>
        </Modal>
    );
}
