import { useRouter } from 'expo-router';
import { Button } from '@/components/Button';
import { Text, View } from '@/tw';

/**
 * Why there is no Share button.
 *
 * A prompt's public link is built from the owner's handle, so an account that
 * has not claimed one has nothing to share, and the share affordances stand
 * down rather than produce a link that 404s. Standing down silently left a
 * creator wondering where Share went; web's `SharePromptDialog` says so and
 * points at Settings, and this is the same message with the same way out.
 */
export function ShareNeedsHandleNotice() {
    const router = useRouter();

    return (
        <View
            className="gap-2 rounded-xl border border-border bg-muted/40 p-4"
            testID="share-needs-handle"
        >
            <Text className="text-sm text-foreground">
                Claim a handle to share your prompts — their public links are built from it.
            </Text>
            <View className="flex-row">
                <Button
                    variant="outline"
                    size="sm"
                    onPress={() => router.push('/settings/profile')}
                    testID="share-needs-handle-action"
                >
                    Set up your handle
                </Button>
            </View>
        </View>
    );
}
