'use client';

import React, { useState, useEffect, useRef } from 'react';
import { Check } from 'lucide-react';
import { TIMING } from '@/config/timing';

interface NotesFieldProps {
    initialValue?: string;
    onSave: (notes: string) => Promise<void>;
    placeholder?: string;
}

export function NotesField({
    initialValue = '',
    onSave,
    placeholder = 'Add private notes...'
}: NotesFieldProps) {
    const [value, setValue] = useState(initialValue);
    const [isSaving, setIsSaving] = useState(false);
    const [lastSaved, setLastSaved] = useState<Date | null>(null);
    const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null);

    useEffect(() => {
        setValue(initialValue);
    }, [initialValue]);

    useEffect(() => {
        // Clear existing timeout
        if (saveTimeoutRef.current) {
            clearTimeout(saveTimeoutRef.current);
        }

        // Only auto-save if value has changed from initial
        if (value !== initialValue) {
            saveTimeoutRef.current = setTimeout(async () => {
                setIsSaving(true);
                try {
                    await onSave(value);
                    setLastSaved(new Date());
                } catch (error) {
                    console.error('Failed to save notes:', error);
                } finally {
                    setIsSaving(false);
                }
            }, TIMING.NOTES_DEBOUNCE); // Debounce for 1 second
        }

        return () => {
            if (saveTimeoutRef.current) {
                clearTimeout(saveTimeoutRef.current);
            }
        };
    }, [value, initialValue, onSave]);

    const getStatusText = () => {
        if (isSaving) return 'Saving...';
        if (lastSaved) return 'Saved';
        return '';
    };

    return (
        <div className="space-y-2">
            <div className="flex items-center justify-between">
                <h4 className="font-semibold text-sm">Notes</h4>
                {(isSaving || lastSaved) && (
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground animate-fade-in">
                        {lastSaved && !isSaving && (
                            <Check className="h-3 w-3 text-success" />
                        )}
                        <span className={isSaving ? 'animate-pulse' : ''}>
                            {getStatusText()}
                        </span>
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
