import { Stack, useRouter } from 'expo-router';
import { AlertCircle } from 'lucide-react-native';
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform } from 'react-native';
import { Button } from '@/components/Button';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Input } from '@/components/Input';
import { Label } from '@/components/Label';
import { RecordingPanel } from '@/components/RecordingPanel';
import { StepProgressBar } from '@/components/StepProgressBar';
import { Textarea } from '@/components/Textarea';
import { useCreatePrompt } from '@/hooks/use-create-prompt';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { cn } from '@/lib/cn';
import {
    MAX_DESCRIPTION_LENGTH,
    MAX_TITLE_LENGTH,
    MIN_TITLE_LENGTH,
} from '@/lib/create-prompt-flow';
import { ScrollView, Text, View } from '@/tw';

/**
 * Create a prompt: record → title → publish.
 *
 * Presented as a modal (registered in `app/_layout.tsx`) rather than pushed:
 * composing is a task you finish or abandon, not a place in the app's
 * hierarchy, and the modal's own dismissal gesture is what "abandon" should
 * mean. That is also why the dismissal is intercepted when there is an unsaved
 * recording — a swipe should not be able to throw away a take.
 *
 * The two-step reveal follows web's `CreatePromptForm`: the recording area owns
 * the screen until a take exists, then the detail fields appear beneath it. Web
 * pre-fills those fields from speech recognition; mobile does not — see the note
 * in `hooks/use-create-prompt.ts`.
 *
 * **Ungated, and gate-agnostic.** Per house policy the client enforces no plan
 * limit. It does not even know which limit might exist: a free-tier cap of one
 * live prompt was planned, never built, and is probably being replaced by a paid
 * number for voicemail (`docs/feature-gates.md`). What this screen does is
 * surface whatever the server rejects with as prose the user can act on, rather
 * than as "something went wrong" — see `describeCreatePromptError`. Whichever
 * gate lands, no change is needed here.
 */
export default function NewPromptScreen() {
    const router = useRouter();
    const colors = useThemeColors();
    const {
        recorder,
        title,
        setTitle,
        description,
        setDescription,
        state,
        hasRecording,
        canSubmit,
        isSubmitting,
        hasFailed,
        submit,
        discard,
        isRestoring,
        restoredFromDraft,
    } = useCreatePrompt();

    /**
     * Which action is waiting on the discard confirmation. Both paths throw the
     * take away, but they end in different places — leaving the screen versus
     * starting over on it — so the dialog has to know which one asked.
     */
    const [discardIntent, setDiscardIntent] = useState<'close' | 'rerecord' | null>(null);

    // Leave only after the server confirms. `replace`, not `push`: the composer
    // is finished and should not be reachable by going back.
    //
    // The new prompt's id rides along as `?share=`, and the Prompts tab opens
    // its share sheet on arrival. Publishing is the moment a creator most wants
    // the link — apps/web makes the same hand-off with `?share=1&promptId=`,
    // and it is the reason its share surface was built as one reusable
    // component rather than a menu item.
    useEffect(() => {
        if (state.stage !== 'done') return;
        router.replace(
            state.postId
                ? { pathname: '/(tabs)/prompts', params: { share: state.postId } }
                : '/(tabs)/prompts',
        );
    }, [state.stage, state.postId, router]);

    const requestClose = useCallback(() => {
        if (isSubmitting) return;
        // An unpublished take is the one thing on this screen that cannot be
        // recreated, so closing over it asks first.
        if (hasRecording) {
            setDiscardIntent('close');
            return;
        }
        router.back();
    }, [hasRecording, isSubmitting, router]);

    const confirmDiscard = useCallback(() => {
        const intent = discardIntent;
        setDiscardIntent(null);
        discard();
        if (intent === 'close') router.back();
    }, [discardIntent, discard, router]);

    const titleTooShort = title.length > 0 && title.trim().length < MIN_TITLE_LENGTH;
    // Two steps: capture, then describe. The rail is the same affordance web
    // puts across the top of its multi-step flows.
    const progress = hasRecording ? 100 : 40;

    return (
        <View className="flex-1 bg-background">
            <Stack.Screen
                options={{
                    headerShown: true,
                    title: 'New prompt',
                    headerStyle: { backgroundColor: colors.background },
                    headerTintColor: colors.foreground,
                    // Publishing is two network calls; letting the sheet be
                    // swiped away mid-flight would strand them.
                    gestureEnabled: !isSubmitting,
                    headerLeft: () => (
                        <Button
                            variant="ghost"
                            size="sm"
                            disabled={isSubmitting}
                            onPress={requestClose}
                            testID="new-prompt-cancel"
                        >
                            Cancel
                        </Button>
                    ),
                }}
            />
            <StepProgressBar value={progress} accessibilityLabel="Prompt creation progress" />

            <KeyboardAvoidingView
                className="flex-1"
                behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            >
                <ScrollView
                    className="flex-1"
                    contentContainerClassName="gap-8 p-6 pb-12"
                    keyboardShouldPersistTaps="handled"
                >
                    {isRestoring ? (
                        <View className="items-center py-12">
                            <ActivityIndicator color={colors.mutedForeground} />
                        </View>
                    ) : (
                        <>
                            {!hasRecording && (
                                <View className="gap-2">
                                    <Text className="text-center text-2xl font-semibold text-foreground">
                                        Ask a question
                                    </Text>
                                    <Text className="text-center text-sm text-muted-foreground">
                                        Callers hear this as your greeting, and answer in their own
                                        voice.
                                    </Text>
                                </View>
                            )}

                            {restoredFromDraft && (
                                <View className="rounded-xl border border-border bg-muted/40 p-4">
                                    <Text className="text-sm text-muted-foreground">
                                        Picked up where you left off — this recording was still
                                        waiting to be published.
                                    </Text>
                                </View>
                            )}

                            <RecordingPanel
                                recorder={recorder}
                                disabled={isSubmitting}
                                onDiscard={() => setDiscardIntent('rerecord')}
                            />

                            {state.error != null && (
                                <View
                                    accessibilityRole="alert"
                                    className="flex-row gap-3 rounded-xl border border-destructive/40 bg-destructive/10 p-4"
                                >
                                    <AlertCircle color={colors.destructive} size={18} />
                                    <Text className="flex-1 text-sm text-destructive">
                                        {state.error}
                                    </Text>
                                </View>
                            )}

                            {hasRecording && (
                                <View className="gap-6">
                                    <View className="gap-2">
                                        <Label>Title *</Label>
                                        <Input
                                            value={title}
                                            onChangeText={setTitle}
                                            editable={!isSubmitting}
                                            maxLength={MAX_TITLE_LENGTH}
                                            placeholder="E.g., What made you start your business?"
                                            // The visible <Label> is not read as
                                            // this field's name on native — see
                                            // the note in Label.tsx.
                                            accessibilityLabel="Prompt title"
                                            className={cn(titleTooShort && 'border-destructive')}
                                            testID="prompt-title-input"
                                        />
                                        <View className="flex-row justify-between">
                                            {titleTooShort ? (
                                                <Text
                                                    accessibilityRole="alert"
                                                    className="text-sm text-destructive"
                                                >
                                                    At least {MIN_TITLE_LENGTH} characters
                                                </Text>
                                            ) : (
                                                <View />
                                            )}
                                            <Text className="text-xs text-muted-foreground">
                                                {title.length}/{MAX_TITLE_LENGTH}
                                            </Text>
                                        </View>
                                    </View>

                                    <View className="gap-2">
                                        <Label>Description</Label>
                                        <Textarea
                                            value={description}
                                            onChangeText={setDescription}
                                            editable={!isSubmitting}
                                            maxLength={MAX_DESCRIPTION_LENGTH}
                                            placeholder="Add context (optional)…"
                                            accessibilityLabel="Prompt description"
                                            testID="prompt-description-input"
                                        />
                                        <Text className="text-right text-xs text-muted-foreground">
                                            {description.length}/{MAX_DESCRIPTION_LENGTH}
                                        </Text>
                                    </View>

                                    <Button
                                        disabled={!canSubmit}
                                        isLoading={isSubmitting}
                                        onPress={() => void submit()}
                                        testID="prompt-submit-button"
                                    >
                                        {state.stage === 'uploading'
                                            ? 'Uploading audio…'
                                            : state.stage === 'creating'
                                              ? 'Publishing…'
                                              : hasFailed
                                                ? 'Try again'
                                                : 'Publish'}
                                    </Button>
                                </View>
                            )}
                        </>
                    )}
                </ScrollView>
            </KeyboardAvoidingView>

            <ConfirmDialog
                visible={discardIntent !== null}
                onCancel={() => setDiscardIntent(null)}
                onConfirm={confirmDiscard}
                title="Discard this recording?"
                description={
                    discardIntent === 'close'
                        ? "You haven't published this yet. The audio will be thrown away."
                        : 'The audio you recorded will be thrown away and you can start again.'
                }
                confirmLabel={discardIntent === 'close' ? 'Discard and leave' : 'Discard'}
                cancelLabel="Keep recording"
                destructive
                testID="discard-recording-dialog"
            />
        </View>
    );
}
