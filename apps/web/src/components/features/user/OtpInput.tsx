'use client';

import React, { useState, useRef, useCallback, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Loader2 } from 'lucide-react';

interface OtpInputProps {
    /** Called when all digits are entered */
    onComplete: (code: string) => void;
    /** Whether verification is in progress */
    isVerifying?: boolean;
    /** Error message to display */
    error?: string | null;
    /** Phone number being verified (for display) */
    phoneNumber?: string;
    /** Called when user wants to go back to dial pad */
    onBack?: () => void;
}

const CODE_LENGTH = 6;

/**
 * OtpInput — 6-digit verification code entry.
 *
 * Appears in the connection line area after the user enters their
 * phone number in the dial pad. Auto-submits when all digits are entered.
 */
export function OtpInput({
    onComplete,
    isVerifying = false,
    error = null,
    phoneNumber,
    onBack,
}: OtpInputProps) {
    const [digits, setDigits] = useState<string[]>(Array(CODE_LENGTH).fill(''));
    const inputRefs = useRef<(HTMLInputElement | null)[]>([]);

    // Focus first input on mount
    useEffect(() => {
        inputRefs.current[0]?.focus();
    }, []);

    const handleChange = useCallback((index: number, value: string) => {
        // Only accept digits
        const digit = value.replace(/\D/g, '').slice(-1);

        setDigits(prev => {
            const next = [...prev];
            next[index] = digit;

            // Auto-submit once every box is filled — regardless of which box
            // the final digit landed in. Keying only off the last index trapped
            // users who corrected an earlier digit last: the code was complete
            // but never submitted, and there's no manual submit button.
            if (digit && next.every(d => d !== '')) {
                // Defer to avoid state update during render
                setTimeout(() => onComplete(next.join('')), 0);
            }

            return next;
        });

        // Advance focus
        if (digit && index < CODE_LENGTH - 1) {
            inputRefs.current[index + 1]?.focus();
        }
    }, [onComplete]);

    const handleKeyDown = useCallback((index: number, e: React.KeyboardEvent) => {
        if (e.key === 'Backspace' && !digits[index] && index > 0) {
            inputRefs.current[index - 1]?.focus();
            setDigits(prev => {
                const next = [...prev];
                next[index - 1] = '';
                return next;
            });
        }
    }, [digits]);

    const handlePaste = useCallback((e: React.ClipboardEvent) => {
        e.preventDefault();
        const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, CODE_LENGTH);
        if (pasted.length === 0) return;

        const newDigits = Array(CODE_LENGTH).fill('');
        for (let i = 0; i < pasted.length; i++) {
            newDigits[i] = pasted[i];
        }
        setDigits(newDigits);

        // Focus next empty or last
        const nextEmpty = newDigits.findIndex(d => d === '');
        inputRefs.current[nextEmpty >= 0 ? nextEmpty : CODE_LENGTH - 1]?.focus();

        // Auto-submit if complete
        if (pasted.length === CODE_LENGTH) {
            setTimeout(() => onComplete(pasted), 0);
        }
    }, [onComplete]);

    return (
        <div className="flex flex-col items-center gap-3 w-full max-w-xs mx-auto">
            <div className="text-center">
                <div className="text-xs text-muted-foreground">
                    Enter the code sent to
                </div>
                {phoneNumber && (
                    <div className="text-sm font-medium mt-0.5">{phoneNumber}</div>
                )}
            </div>

            {/* Digit inputs */}
            <div className="flex gap-2" onPaste={handlePaste}>
                {digits.map((digit, i) => (
                    <input
                        key={i}
                        ref={el => { inputRefs.current[i] = el; }}
                        type="text"
                        inputMode="numeric"
                        maxLength={1}
                        value={digit}
                        onChange={e => handleChange(i, e.target.value)}
                        onKeyDown={e => handleKeyDown(i, e)}
                        disabled={isVerifying}
                        className="w-11 h-13 rounded-xl border border-border bg-card text-center text-xl font-bold focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-colors disabled:opacity-50"
                        aria-label={`Digit ${i + 1}`}
                    />
                ))}
            </div>

            {/* Verifying spinner */}
            {isVerifying && (
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="flex items-center gap-2 text-xs text-muted-foreground"
                >
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Verifying...
                </motion.div>
            )}

            {/* Error */}
            <AnimatePresence>
                {error && (
                    <motion.p
                        initial={{ opacity: 0, y: -4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0 }}
                        className="text-xs text-destructive text-center max-w-[220px]"
                    >
                        {error}
                    </motion.p>
                )}
            </AnimatePresence>

            {/* Back to dial pad — only show if handler provided */}
            {onBack && !isVerifying && (
                <button
                    type="button"
                    onClick={onBack}
                    className="text-xs text-muted-foreground/60 hover:text-foreground transition-colors"
                >
                    Different number
                </button>
            )}
        </div>
    );
}
