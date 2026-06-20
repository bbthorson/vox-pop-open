'use client';

import React, { useState, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Delete } from 'lucide-react';
import CountryCodeSelect, { type CountryCode, getMaxDigits } from '@vox-pop/ui/components/ui/CountryCodeSelect';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';

interface DialPadProps {
    /** Error message to display */
    error?: string | null;
    /** Current country code */
    countryCode?: CountryCode;
    /** Called when the user selects a different country code */
    onCountryCodeChange?: (code: CountryCode) => void;
    /** Called with the full E.164 number and completion state. */
    onDigitsChange?: (digits: string, isComplete: boolean) => void;
    /**
     * Seeds the input on first render (e.g. a `?phone=` deep-link).
     * Only read on mount — subsequent prop changes are ignored.
     */
    initialDigits?: string;
}
/**
 * DialPad — Phone-style keypad for entering a phone number.
 *
 * Designed to fit in the connection line area between the two dots.
 * Reframes "sign up" as "dialing in" — entering your phone number
 * like you're making a call.
 *
 * @see CLAUDE.md "Branding: Two Dots" → "Dial Pad Auth UX"
 */
export function DialPad({
    error = null,
    countryCode = '+1',
    onCountryCodeChange,
    onDigitsChange,
    initialDigits,
}: DialPadProps) {
    // Seed once on mount — ignore prop changes after that.
    const [digits, setDigits] = useState(() =>
        (initialDigits || '').replace(/\D/g, '').slice(0, getMaxDigits(countryCode))
    );

    const maxDigits = getMaxDigits(countryCode);

    const handlePress = useCallback((digit: string) => {
        setDigits(prev => {
            if (prev.length >= maxDigits) return prev;
            const next = prev + digit;
            onDigitsChange?.(next, next.length === maxDigits);
            return next;
        });
    }, [onDigitsChange, maxDigits]);

    const handleDelete = useCallback(() => {
        setDigits(prev => {
            const next = prev.slice(0, -1);
            onDigitsChange?.(next, false);
            return next;
        });
    }, [onDigitsChange]);

    // Keyboard support — listen for digit keys and backspace
    React.useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            // Ignore if user is typing in an input/textarea
            if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
            if (e.key >= '0' && e.key <= '9') {
                handlePress(e.key);
            } else if (e.key === 'Backspace' || e.key === 'Delete') {
                handleDelete();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [handlePress, handleDelete]);

    // Format display: (555) 867-5309
    const formatDisplay = (raw: string): string => {
        if (raw.length === 0) return '';
        if (raw.length <= 3) return `(${raw}`;
        if (raw.length <= 6) return `(${raw.slice(0, 3)}) ${raw.slice(3)}`;
        return `(${raw.slice(0, 3)}) ${raw.slice(3, 6)}-${raw.slice(6)}`;
    };

    const KEYS = [
        ['1', '2', '3'],
        ['4', '5', '6'],
        ['7', '8', '9'],
        ['', '0', 'delete'],
    ];

    return (
        <div className="flex flex-col items-center gap-2 w-full h-full max-w-sm mx-auto">
            {/* Phone number display */}
            <div className="text-center mb-1">
                <div className="text-sm text-muted-foreground mb-0.5">
                    Enter your phone number to reply
                </div>
                <div className="text-xs text-muted-foreground/60">
                    We&apos;ll send a one-time verification code
                </div>
                <div className="h-8 flex items-center justify-center">
                    <CountryCodeSelect
                        value={countryCode as CountryCode}
                        onChange={(code) => {
                            onCountryCodeChange?.(code);
                            // Reset digits when country changes (different maxDigits)
                            setDigits('');
                            onDigitsChange?.('', false);
                        }}
                        className="mr-1"
                    />
                    <span className="text-lg font-heading font-bold tracking-wide min-w-[160px] text-center">
                        {formatDisplay(digits) || (
                            <span className="text-muted-foreground/40">(___) ___-____</span>
                        )}
                    </span>
                </div>
            </div>

            {/* Keypad grid — fills available width */}
            <div className="grid grid-cols-3 gap-2 w-full flex-grow pb-2">
                {KEYS.flat().map((key, i) => {
                    if (key === '') {
                        return <div key={i} />;
                    }
                    if (key === 'delete') {
                        return (
                            <motion.button
                                key="delete"
                                type="button"
                                onClick={handleDelete}
                                disabled={digits.length === 0}
                                className="w-full h-full min-h-[56px] rounded-xl flex items-center justify-center text-muted-foreground hover:bg-accent/50 transition-colors disabled:opacity-30"
                                whileTap={{ scale: 0.9 }}
                                aria-label="Delete last digit"
                            >
                                <Delete className="h-4 w-4" />
                            </motion.button>
                        );
                    }
                    return (
                        <motion.button
                            key={key}
                            type="button"
                            onClick={() => handlePress(key)}
                            disabled={digits.length >= maxDigits}
                            className="w-full h-full min-h-[56px] rounded-xl bg-card border border-border/50 flex items-center justify-center text-lg font-medium hover:bg-accent/30 transition-colors disabled:opacity-50"
                            whileTap={{ scale: 0.92 }}
                        >
                            {key}
                        </motion.button>
                    );
                })}
            </div>

            {/* Error message */}
            <AnimatePresence>
                {error && (
                    <motion.p
                        initial={{ opacity: 0, y: -4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0 }}
                        className="text-xs text-destructive text-center max-w-[200px]"
                    >
                        {error}
                    </motion.p>
                )}
            </AnimatePresence>

            {/* Consent disclosure */}
            <p className="text-[10px] text-muted-foreground/50 text-center max-w-[240px] leading-tight">
                By verifying, you agree the creator may contact you about their content per our{' '}
                <a href={`${APP_CONFIG.MARKETING_URL}/privacy`} target="_blank" rel="noopener noreferrer" className="underline hover:text-muted-foreground">Privacy Policy</a>.
            </p>
        </div>
    );
}
