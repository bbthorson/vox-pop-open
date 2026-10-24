'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Check, AlertCircle } from 'lucide-react';

interface DisplayNameFieldProps {
    initialValue?: string;
    onSave: (displayName: string) => Promise<void>;
    placeholder?: string;
}

/** Mirrors NotesField's indicator states — `error` stays visible until the next
 *  attempt resolves, so a failed save never leaves "Saved" on screen. */
type SaveState = 'idle' | 'saving' | 'saved' | 'error';

/**
 * The viewer's own label for a contact.
 *
 * Saves on blur and on Enter rather than on a debounce like NotesField: a name
 * is short and deliberate, and firing mid-word would write "Ja", "Jan", "Jane"
 * as three separate labels. The unmount flush is kept, though — both callers
 * remount this via `key={person.profile.id}`, so switching contacts with an
 * uncommitted edit would otherwise drop it silently, and the closure in
 * `onSaveRef` is still bound to the contact the text belongs to.
 *
 * Writes a per-viewer enrichment, never the target's profile. See
 * `specs/future/contact-creation.md` § 4.
 */
export function DisplayNameField({
    initialValue = '',
    onSave,
    placeholder = 'Add a name…',
}: DisplayNameFieldProps) {
    const [value, setValue] = useState(initialValue);
    const [saveState, setSaveState] = useState<SaveState>('idle');

    // The last value known to be persisted. Compared against on every commit so
    // a blur that changed nothing (tabbing through the field) doesn't write.
    const savedRef = useRef(initialValue);
    // Edited-but-unsent text, read by the unmount flush — so it must be a ref.
    const pendingRef = useRef<string | null>(null);
    // `onSave` is a fresh closure per selection; the unmount effect must run
    // only on unmount, so it reads the latest one through a ref.
    const onSaveRef = useRef(onSave);
    useEffect(() => {
        onSaveRef.current = onSave;
    }, [onSave]);

    // A new `initialValue` (another contact selected) resets the field. The
    // state half happens during render, React's pattern for adjusting state to
    // a prop, so the old text never paints against the new contact; the refs
    // can't be written during render, so they follow in an effect.
    const [syncedInitial, setSyncedInitial] = useState(initialValue);
    if (initialValue !== syncedInitial) {
        setSyncedInitial(initialValue);
        setValue(initialValue);
    }
    useEffect(() => {
        savedRef.current = initialValue;
        pendingRef.current = null;
    }, [initialValue]);

    // Track the dirty value so the unmount flush can send it even if the field
    // never blurred.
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
            console.error('Failed to save contact name:', error);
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
            void onSaveRef.current(pending).catch((error) => {
                console.error('Failed to flush contact name on unmount:', error);
            });
        };
    }, []);

    return (
        <div className="space-y-2">
            <div className="flex h-4 items-center justify-end">
                {saveState !== 'idle' && (
                    <div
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
                                onClick={() => void save(pendingRef.current ?? value.trim())}
                                className="underline hover:no-underline cursor-pointer"
                            >
                                Retry
                            </button>
                        )}
                    </div>
                )}
            </div>
            <input
                type="text"
                value={value}
                maxLength={120}
                onChange={(e) => setValue(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                        e.currentTarget.blur();
                    } else if (e.key === 'Escape') {
                        // Abandon the edit rather than committing it.
                        setValue(savedRef.current);
                        pendingRef.current = null;
                    }
                }}
                placeholder={placeholder}
                className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm focus:ring-2 focus:ring-ring focus:border-transparent transition-all"
                aria-label="Contact name"
            />
        </div>
    );
}
