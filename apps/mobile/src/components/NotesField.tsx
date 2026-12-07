import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Check } from 'lucide-react-native';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Pressable, Text, View } from '@/tw';
import { Textarea } from './Textarea';

/**
 * Auto-save debounce, in ms. The same 1000 as web's `TIMING.NOTES_DEBOUNCE` —
 * a local constant rather than an import because `apps/web/src/config/timing`
 * is not on mobile's importable list, and one number is not worth widening it.
 */
const SAVE_DEBOUNCE_MS = 1000;

interface NotesFieldProps {
    initialValue?: string;
    /** Must reject on failure — that is what drives the error state below. */
    onSave: (notes: string) => Promise<void>;
    placeholder?: string;
    /** Names the field for tests; defaults to a generic `notes`. */
    testID?: string;
}

/**
 * Save indicator state. `error` keeps the *last* failure visible until the next
 * attempt resolves — a failed save must never leave "Saved" on screen.
 */
type SaveState = 'idle' | 'saving' | 'saved' | 'error';

/**
 * Private, autosaving notes — the port of `apps/web`'s `NotesField`.
 *
 * Two callers, and neither is more the owner than the other: notes on one
 * voicemail (`/replies/[id]`, `POST /replies/{id}/notes`) and notes on a person
 * (`/people/[uid]`, `POST /people/{uid}/notes`). Both are per-viewer CRM text
 * with the same autosave contract, which is why this takes an `onSave` and knows
 * nothing about either endpoint.
 *
 * The autosave behaviour is carried over intact, because every part of it is
 * there to stop an edit being silently lost:
 *
 *   - **Debounced**, so typing does not issue a request per keystroke.
 *   - **Flushed on unmount**, because the caller remounts this field via
 *     `key={id}` when the selection changes — without the flush, moving to
 *     another voicemail inside the debounce window threw the edit away. On
 *     mobile the same window is closed by navigating back, which unmounts the
 *     whole screen.
 *   - **A failed save puts the text back in the pending slot**, so the unmount
 *     flush (or Retry) can still send it, instead of reporting "Saved" over an
 *     edit that never left the device.
 *
 * What changed for native: `<textarea>` becomes {@link Textarea}, and the
 * indicator's `role="status"` becomes `accessibilityLiveRegion="polite"` —
 * TalkBack's equivalent, and the announcement matters most in the error case.
 */
export function NotesField({
    initialValue = '',
    onSave,
    placeholder = 'Add private notes…',
    testID = 'notes',
}: NotesFieldProps) {
    const [value, setValue] = useState(initialValue);
    const [prevInitial, setPrevInitial] = useState(initialValue);
    // A fresh `initialValue` means the row was refreshed underneath us (or the
    // caller reused this instance for another voicemail).
    if (prevInitial !== initialValue) {
        setPrevInitial(initialValue);
        setValue(initialValue);
    }
    const [saveState, setSaveState] = useState<SaveState>('idle');
    const colors = useThemeColors();
    const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Text the debounce timer is holding but hasn't sent yet. Read by the
    // unmount flush below, so it has to be a ref, not state.
    const pendingRef = useRef<string | null>(null);
    // `onSave` is a new closure whenever the caller's selection changes; the
    // unmount effect can't depend on it (it must run only on unmount), so it
    // reads the latest one through a ref.
    const onSaveRef = useRef(onSave);
    useEffect(() => {
        onSaveRef.current = onSave;
    }, [onSave]);

    const save = useCallback(async (next: string) => {
        pendingRef.current = null;
        setSaveState('saving');
        try {
            await onSaveRef.current(next);
            setSaveState('saved');
        } catch (error) {
            console.error('[NotesField] failed to save notes:', error);
            pendingRef.current = next;
            setSaveState('error');
        }
    }, []);

    useEffect(() => {
        if (saveTimeoutRef.current) {
            clearTimeout(saveTimeoutRef.current);
        }

        if (value !== initialValue) {
            pendingRef.current = value;
            saveTimeoutRef.current = setTimeout(() => {
                void save(value);
            }, SAVE_DEBOUNCE_MS);
        } else {
            // Edited back to where it started (or the caller pushed a fresh
            // `initialValue`): there is nothing to save, so drop anything the
            // pending slot is still holding — otherwise the unmount flush would
            // re-send stale text the user has already backed out of.
            pendingRef.current = null;
        }

        return () => {
            if (saveTimeoutRef.current) {
                clearTimeout(saveTimeoutRef.current);
            }
        };
    }, [value, initialValue, save]);

    // Unmount flush. Deliberately fire-and-forget: the component is gone and
    // there is no indicator left to update — but the closure in `onSaveRef` is
    // still bound to the *old* id, which is exactly the row the text belongs to.
    useEffect(() => {
        return () => {
            const pending = pendingRef.current;
            if (pending === null) return;
            pendingRef.current = null;
            void onSaveRef.current(pending).catch((error: unknown) => {
                console.error('[NotesField] failed to flush notes on unmount:', error);
            });
        };
    }, []);

    const retry = useCallback(() => {
        void save(pendingRef.current ?? value);
    }, [save, value]);

    return (
        <View className="gap-2">
            {/* The row is always mounted at a fixed height so the textarea does
                not jump when the indicator appears and disappears. */}
            <View className="h-4 flex-row items-center justify-end gap-1.5">
                {saveState !== 'idle' && (
                    <View
                        accessibilityLiveRegion="polite"
                        className="flex-row items-center gap-1.5"
                    >
                        {saveState === 'saved' && <Check size={12} color={colors.success} />}
                        {saveState === 'error' && (
                            <AlertCircle size={12} color={colors.destructive} />
                        )}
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
            <Textarea
                value={value}
                onChangeText={setValue}
                placeholder={placeholder}
                accessibilityLabel="Notes"
                className="min-h-[100px]"
                testID={testID}
            />
        </View>
    );
}
