'use client';

import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle, Loader2 } from 'lucide-react';
import { Input, type InputProps } from '@vox-pop/ui/components/ui/input';
import { cn } from '@vox-pop/ui/lib/utils';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import {
    HANDLE_CHECK_DEBOUNCE_MS,
    normalizeHandle,
    shouldCheckHandle,
    type HandleAvailability,
} from 'shared/types/settings';

/**
 * Debounced availability of a candidate handle, against
 * `GET /users/me/handle/available`.
 *
 * `shouldCheckHandle` (shared with apps/mobile) decides when a request is worth
 * spending: never for a too-short candidate, never for the handle the account
 * already holds. A failed check falls back to `idle` rather than `taken`, so a
 * network blip never blocks a save; the server still rejects a real clash.
 */
export function useHandleAvailability(handle: string, currentHandle?: string | null): HandleAvailability {
    const authenticatedApi = useAuthenticatedApi();
    // Only the server's answer is state, keyed by the candidate it answers for.
    // `idle` and `checking` are derived below, so the effect never sets state
    // synchronously, and a slow response for an earlier candidate can't be
    // shown against the one now in the field.
    const [answer, setAnswer] = useState<{ handle: string; status: HandleAvailability } | null>(null);
    const shouldCheck = shouldCheckHandle(handle, currentHandle);

    useEffect(() => {
        if (!shouldCheck) return;

        const timer = setTimeout(async () => {
            try {
                const data = await authenticatedApi.getData<{ available: boolean }>(
                    `/users/me/handle/available?candidate=${encodeURIComponent(handle)}`,
                );
                setAnswer({ handle, status: data.available ? 'available' : 'taken' });
            } catch {
                setAnswer({ handle, status: 'idle' });
            }
        }, HANDLE_CHECK_DEBOUNCE_MS);

        return () => clearTimeout(timer);
    }, [handle, shouldCheck, authenticatedApi]);

    if (!shouldCheck) return 'idle';
    return answer?.handle === handle ? answer.status : 'checking';
}

interface HandleInputProps {
    /**
     * The current handle, for the URL preview. Pass it controlled (onboarding),
     * or leave the input uncontrolled and pass react-hook-form's `register`
     * result through `inputProps` (settings) — either way this is what the
     * preview line shows.
     */
    handle: string;
    /** Called with the normalized value on every keystroke. */
    onHandleChange: (next: string) => void;
    /** From {@link useHandleAvailability}. */
    status: HandleAvailability;
    /** Controlled value. Omit when `inputProps` carries a registered ref. */
    value?: string;
    size?: InputProps['size'];
    id?: string;
    autoFocus?: boolean;
    /** Validation error from the form, shown in place of the availability line. */
    error?: string;
    inputProps?: Omit<InputProps, 'size' | 'value' | 'id' | 'autoFocus'>;
    testId?: string;
}

/**
 * The one handle field: an "@" prefix, normalization on every keystroke, a
 * live availability state, and the public URL it will produce.
 *
 * Settings and onboarding each built their own. Onboarding's normalized with
 * an inline regex and never checked availability, so a taken handle was only
 * discovered on submit; settings checked, but with different messages and
 * geometry. Normalizing per keystroke keeps the visible value one the schema
 * accepts, rather than silently rewriting it on save.
 */
export function HandleInput({
    handle,
    onHandleChange,
    status,
    value,
    size = 'default',
    id,
    autoFocus,
    error,
    inputProps,
    testId,
}: HandleInputProps) {
    const isFocus = size === 'focus';
    const messageId = id ? `${id}-status` : undefined;
    return (
        <div>
            <div className="relative">
                <span
                    className={cn(
                        'pointer-events-none absolute top-1/2 -translate-y-1/2 text-muted-foreground',
                        isFocus ? 'left-4 text-lg font-medium' : 'left-3',
                    )}
                    aria-hidden="true"
                >
                    @
                </span>
                <Input
                    {...inputProps}
                    id={id}
                    data-testid={testId}
                    size={size}
                    value={value}
                    autoFocus={autoFocus}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    aria-describedby={messageId}
                    aria-invalid={status === 'taken' || !!error || undefined}
                    className={cn(isFocus ? 'pl-9 pr-10' : 'pl-7 pr-9', inputProps?.className)}
                    onChange={(e) => {
                        inputProps?.onChange?.(e);
                        onHandleChange(normalizeHandle(e.target.value));
                    }}
                />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" aria-hidden="true">
                    {status === 'checking' && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                    {status === 'available' && <CheckCircle className="h-4 w-4 text-success" />}
                    {status === 'taken' && <AlertCircle className="h-4 w-4 text-destructive" />}
                </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
                Your public URL is{' '}
                <span className="font-mono text-foreground">
                    {APP_CONFIG.PUBLIC_HOST}/@{handle || 'yourhandle'}
                </span>
                . Lowercase letters, numbers, underscores.
            </p>
            <p id={messageId} aria-live="polite" className="text-xs">
                {error ? (
                    <span className="mt-1 block text-destructive">{error}</span>
                ) : status === 'taken' ? (
                    <span className="mt-1 block text-destructive">This handle is already taken.</span>
                ) : status === 'available' ? (
                    <span className="mt-1 block text-success">Handle is available.</span>
                ) : null}
            </p>
        </div>
    );
}
