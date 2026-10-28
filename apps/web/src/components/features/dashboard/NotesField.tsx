'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Check, AlertCircle } from 'lucide-react';
import { TIMING } from '@/config/timing';

interface NotesFieldProps {
    initialValue?: string;
    onSave: (notes: string) => Promise<void>;
    placeholder?: string;
}

/** Save indicator state. `error` keeps the *last* failure visible until the next
 *  attempt resolves — a failed save must never leave "Saved" on screen (C5). */
type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export function NotesField({
    initialValue = '',
    onSave,
    placeholder = 'Add private notes...'
}: NotesFieldProps) {
    const [value, setValue] = useState(initialValue);
    const [saveState, setSaveState] = useState<SaveState>('idle');
    const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null);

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

    // The text most recently handed to `onSave`. Both callers write the saved
    // text back into the cache that feeds `initialValue`, so a new
    // `initialValue` equal to this is our own save coming home, not news.
    const [lastSent, setLastSent] = useState<string | null>(null);

    // A new `initialValue` (the notes query resolving, or the server's copy
    // changing) resets the field, during render rather than in an effect:
    // React's pattern for adjusting state to a prop.
    //
    // Except the echo of our own save. The field is already at or past that
    // text: resetting it would erase whatever was typed while the request was
    // in flight — and with the field then equal to `initialValue`, the effect
    // below would drop the pending save too, so the tail was never sent.
    const [syncedInitial, setSyncedInitial] = useState(initialValue);
    if (initialValue !== syncedInitial) {
        setSyncedInitial(initialValue);
        if (initialValue !== lastSent) setValue(initialValue);
    }

    const save = useCallback(async (next: string) => {
        pendingRef.current = null;
        setLastSent(next);
        setSaveState('saving');
        try {
            await onSaveRef.current(next);
            setSaveState('saved');
        } catch (error) {
            console.error('Failed to save notes:', error);
            // Put the text back in the pending slot so the unmount flush (or a
            // manual Retry) picks it up. Without this a failed save silently
            // dropped the edit while the indicator still read "Saved".
            pendingRef.current = next;
            setSaveState('error');
        }
    }, []);

    useEffect(() => {
        // Clear existing timeout
        if (saveTimeoutRef.current) {
            clearTimeout(saveTimeoutRef.current);
        }

        // Only auto-save if value has changed from initial
        if (value !== initialValue) {
            pendingRef.current = value;
            saveTimeoutRef.current = setTimeout(() => {
                void save(value);
            }, TIMING.NOTES_DEBOUNCE); // Debounce for 1 second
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

    // Unmount flush (C5). Both callers remount this field via `key={id}` when
    // the selection changes, so without this, switching replies within the
    // 1000ms debounce window threw the edit away with no warning. Deliberately
    // fire-and-forget: the component is gone, there is no indicator left to
    // update — but the closure in `onSaveRef` is still bound to the *old* id,
    // which is exactly the row the text belongs to.
    useEffect(() => {
        return () => {
            const pending = pendingRef.current;
            if (pending === null) return;
            pendingRef.current = null;
            void onSaveRef.current(pending).catch((error) => {
                console.error('Failed to flush notes on unmount:', error);
            });
        };
    }, []);

    const retry = useCallback(() => {
        const pending = pendingRef.current ?? value;
        void save(pending);
    }, [save, value]);

    return (
        <div className="space-y-2">
            {/* No heading here — every caller already renders its own ("Reply
                Notes" in ReplyDetailPanel, "Notes" in PersonDetailPanel), so
                owning one too rendered the word twice on screen and nested a
                second heading under theirs in the a11y tree. The textarea's
                `aria-label` still names the field. The row is always mounted at
                a fixed height so the textarea doesn't jump when the save
                indicator appears and disappears. */}
            <div className="flex h-4 items-center justify-end">
                {saveState !== 'idle' && (
                    <div
                        // `role="status"` so the save outcome is announced; the
                        // error case is the one a user must not miss.
                        role="status"
                        className={
                            saveState === 'error'
                                ? 'flex items-center gap-1.5 text-xs text-destructive animate-fade-in'
                                : 'flex items-center gap-1.5 text-xs text-muted-foreground animate-fade-in'
                        }
                    >
                        {saveState === 'saved' && <Check className="h-3 w-3 text-success" />}
                        {saveState === 'error' && <AlertCircle className="h-3 w-3" />}
                        <span className={saveState === 'saving' ? 'animate-pulse' : ''}>
                            {saveState === 'saving' && 'Saving...'}
                            {saveState === 'saved' && 'Saved'}
                            {saveState === 'error' && "Couldn't save"}
                        </span>
                        {saveState === 'error' && (
                            <button
                                type="button"
                                onClick={retry}
                                className="underline hover:no-underline cursor-pointer"
                            >
                                Retry
                            </button>
                        )}
                    </div>
                )}
            </div>
            <textarea
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={placeholder}
                className="w-full p-3 rounded-lg border border-border bg-background min-h-[100px] text-sm resize-none focus:ring-2 focus:ring-ring focus:border-transparent transition-all"
                aria-label="Notes"
            />
        </div>
    );
}
