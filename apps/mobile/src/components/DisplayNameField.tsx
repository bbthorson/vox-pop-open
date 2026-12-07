import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Check } from 'lucide-react-native';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Pressable, Text, View } from '@/tw';
import { Input } from './Input';

/** Matches `PersonNotesUpdateSchema.displayName` — a longer name is a 400. */
const MAX_LENGTH = 120;

interface DisplayNameFieldProps {
    initialValue?: string;
    /** Must reject on failure — that is what drives the error state below. */
    onSave: (displayName: string) => Promise<void>;
    placeholder?: string;
}

/** Mirrors {@link NotesField}'s indicator states. */
type SaveState = 'idle' | 'saving' | 'saved' | 'error';

/**
 * The viewer's own label for a person — the port of `apps/web`'s
 * `DisplayNameField`.
 *
 * **Commits on blur and on the keyboard's return key, not on a debounce** like
 * `NotesField`. A name is short and deliberate, and a timer would write "Ja",
 * "Jan", "Jane" as three separate labels — three requests and, for a moment, a
 * list row named after half a word.
 *
 * The unmount flush is kept, and matters more here than on web: the thing that
 * unmounts this on a phone is navigating back, which is exactly how someone
 * leaves after typing a name. The closure in `onSaveRef` is still bound to the
 * person the text belongs to.
 *
 * Writes a per-viewer enrichment, never the target's profile — see
 * `specs/future/contact-creation.md` § 4. On this surface it is also *not* the
 * device address book: an address-book name is device-canonical (spec § 7) and
 * appears here only as the placeholder, so saving cannot quietly copy raw
 * contact PII to the server.
 */
export function DisplayNameField({
    initialValue = '',
    onSave,
    placeholder = 'Add a name…',
}: DisplayNameFieldProps) {
    const [value, setValue] = useState(initialValue);
    const [prevInitial, setPrevInitial] = useState(initialValue);
    if (prevInitial !== initialValue) {
        setPrevInitial(initialValue);
        setValue(initialValue);
    }
    const [saveState, setSaveState] = useState<SaveState>('idle');
    const colors = useThemeColors();

    // The last value known to be committed. Compared against on every commit so
    // a blur that changed nothing (tapping past the field) doesn't write.
    const savedRef = useRef(initialValue);
    // Edited-but-unsent text, read by the unmount flush — so it must be a ref.
    const pendingRef = useRef<string | null>(null);
    // `onSave` is a fresh closure per person; the unmount effect must run only on
    // unmount, so it reads the latest one through a ref.
    const onSaveRef = useRef(onSave);
    useEffect(() => {
        onSaveRef.current = onSave;
    }, [onSave]);

    useEffect(() => {
        savedRef.current = initialValue;
        pendingRef.current = null;
    }, [initialValue]);

    // Track the dirty value so the unmount flush can send it even if the field
    // never blurred — on a phone, navigating back never blurs it.
    useEffect(() => {
        pendingRef.current = value.trim() === savedRef.current ? null : value.trim();
    }, [value]);

    const save = useCallback(async (next: string) => {
        setSaveState('saving');
        try {
            await onSaveRef.current(next);
            savedRef.current = next;
            pendingRef.current = null;
            setSaveState('saved');
        } catch (error) {
            console.error('[DisplayNameField] failed to save name:', error);
            // Leave it pending so Retry (and the unmount flush) can pick it up.
            pendingRef.current = next;
            setSaveState('error');
        }
    }, []);

    const commit = useCallback(() => {
        const next = value.trim();
        if (next === savedRef.current) return;
        void save(next);
    }, [save, value]);

    useEffect(() => {
        return () => {
            const pending = pendingRef.current;
            if (pending === null) return;
            pendingRef.current = null;
            void onSaveRef.current(pending).catch((error: unknown) => {
                console.error('[DisplayNameField] failed to flush name on unmount:', error);
            });
        };
    }, []);

    const retry = useCallback(() => {
        void save(pendingRef.current ?? value.trim());
    }, [save, value]);

    return (
        <View className="gap-2">
            {/* Always mounted at a fixed height so the field doesn't jump when
                the indicator appears and disappears. */}
            <View className="h-4 flex-row items-center justify-end gap-1.5">
                {saveState !== 'idle' && (
                    <View accessibilityLiveRegion="polite" className="flex-row items-center gap-1.5">
                        {saveState === 'saved' && <Check size={12} color={colors.success} />}
                        {saveState === 'error' && <AlertCircle size={12} color={colors.destructive} />}
                        <Text
                            className={
                                saveState === 'error'
                                    ? 'text-xs text-destructive'
                                    : 'text-xs text-muted-foreground'
                            }
                        >
                            {saveState === 'saving' && 'Saving…'}
                            {saveState === 'saved' && 'Saved'}
                            {saveState === 'error' && "Couldn't save"}
                        </Text>
                        {saveState === 'error' && (
                            <Pressable accessibilityRole="button" onPress={retry}>
                                <Text className="text-xs font-medium text-primary underline">
                                    Retry
                                </Text>
                            </Pressable>
                        )}
                    </View>
                )}
            </View>
            <Input
                value={value}
                onChangeText={setValue}
                maxLength={MAX_LENGTH}
                onBlur={commit}
                // `blurOnSubmit` fires onBlur, which commits — one path instead
                // of two. Web's Escape-to-abandon has no keyboard analogue here.
                onSubmitEditing={commit}
                returnKeyType="done"
                placeholder={placeholder}
                accessibilityLabel="Name for this person"
                // A person's name is not a sentence, and autocorrect rewriting a
                // surname it doesn't recognize is worse than no help at all.
                autoCorrect={false}
                autoCapitalize="words"
                testID="person-display-name"
            />
        </View>
    );
}
