import { Stack } from 'expo-router';
import { CloudOff, RefreshCw, Trash2 } from 'lucide-react-native';
import { useState } from 'react';
import { FlatList } from 'react-native';
import { Button } from '@/components/Button';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState } from '@/components/EmptyState';
import type { OutboxRow } from '@/db';
import { useStuckWrites } from '@/hooks/use-sync';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { describeOutboxRow } from '@/sync/describe';
import { Text, View } from '@/tw';

/**
 * Unsaved changes — where a retired outbox row goes.
 *
 * The outbox sets a write aside after five rejections so one broken row cannot
 * wedge the queue behind it (`MAX_ATTEMPTS` in `sync/outbox.ts`). That keeps
 * the app working and, on its own, loses the user's edit in the worst possible
 * way: the optimistic value is still on screen, the server never took it, and
 * nothing says so. This screen is the other half of that decision.
 *
 * Two actions, because there are exactly two things a person can decide here:
 *
 *   - **Try again** — the usual reason a write sticks is a condition that has
 *     since changed (the rule was deleted on the web dashboard, the number was
 *     rejected and has since been fixed). Requeues with a full budget and asks
 *     for a pass immediately.
 *   - **Discard** — stop trying. Note that this does not revert anything
 *     locally; dropping the queued row is what releases the field back to the
 *     server, so the next pull reconciles it normally. That is why the confirm
 *     copy says the server's version will win rather than "this will be
 *     deleted".
 *
 * There is deliberately no bulk "retry all": five rows stuck for five different
 * reasons is the normal case, and the error text is per row.
 */
export default function SyncScreen() {
    const colors = useThemeColors();
    const { rows, retryWrite, discardWrite, isBusy } = useStuckWrites();
    const [pendingDiscard, setPendingDiscard] = useState<OutboxRow | null>(null);

    const headerOptions = {
        headerShown: true,
        title: 'Unsaved changes',
        headerStyle: { backgroundColor: colors.background },
        headerTintColor: colors.foreground,
    } as const;

    return (
        <View className="flex-1 bg-background">
            {/* Outside `(tabs)`, and the root Stack sets `headerShown: false` —
                same reason `settings.tsx` and `replies/[id].tsx` re-enable it. */}
            <Stack.Screen options={headerOptions} />

            {rows.length === 0 ? (
                <EmptyState
                    icon={CloudOff}
                    title="Everything is saved"
                    description="Changes you make offline are queued here until they reach the server. Nothing is waiting right now."
                />
            ) : (
                <FlatList
                    data={rows}
                    keyExtractor={(row) => String(row.id)}
                    contentContainerClassName="gap-3 p-4"
                    ListHeaderComponent={
                        <Text className="text-sm text-muted-foreground">
                            These changes are saved on this device but the server has refused them.
                            They are still shown in the app.
                        </Text>
                    }
                    renderItem={({ item }) => (
                        <StuckWriteCard
                            row={item}
                            disabled={isBusy}
                            onRetry={() => retryWrite(item.id)}
                            onDiscard={() => setPendingDiscard(item)}
                        />
                    )}
                />
            )}

            <ConfirmDialog
                visible={pendingDiscard !== null}
                title="Discard this change?"
                description="This device stops trying to save it. The version stored on the server becomes the one you see, on the next refresh."
                confirmLabel="Discard"
                destructive
                onCancel={() => setPendingDiscard(null)}
                onConfirm={() => {
                    if (pendingDiscard) discardWrite(pendingDiscard.id);
                    setPendingDiscard(null);
                }}
            />
        </View>
    );
}

function StuckWriteCard({
    row,
    disabled,
    onRetry,
    onDiscard,
}: {
    row: OutboxRow;
    disabled: boolean;
    onRetry: () => void;
    onDiscard: () => void;
}) {
    const colors = useThemeColors();
    const { title, subject } = describeOutboxRow(row);

    return (
        <View className="gap-3 rounded-xl border border-border p-4">
            <View className="gap-1">
                <Text className="text-base font-semibold text-foreground">{title}</Text>
                {subject !== '' && (
                    <Text className="text-sm text-muted-foreground">{subject}</Text>
                )}
            </View>

            {/* The server's own words. This screen exists to be screenshotted
                into a bug report, same as the database-failure screen. */}
            {row.last_error != null && (
                <Text className="rounded-lg bg-muted p-3 font-mono text-xs text-muted-foreground">
                    {row.last_error}
                </Text>
            )}

            <View className="flex-row gap-2">
                <Button
                    variant="outline"
                    size="sm"
                    className="flex-1"
                    disabled={disabled}
                    onPress={onRetry}
                    icon={<RefreshCw color={colors.foreground} size={16} />}
                >
                    Try again
                </Button>
                <Button
                    variant="ghost"
                    size="sm"
                    className="flex-1"
                    disabled={disabled}
                    onPress={onDiscard}
                    textClassName="text-destructive"
                    icon={<Trash2 color={colors.destructive} size={16} />}
                >
                    Discard
                </Button>
            </View>
        </View>
    );
}
