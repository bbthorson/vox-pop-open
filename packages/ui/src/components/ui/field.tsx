import * as React from 'react';

import { cn } from '../../lib/utils';

/**
 * A labelled form control: label, the control, help text, error.
 *
 * Promoted from apps/web's settings `primitives.tsx` so onboarding and the
 * new-prompt form stop keeping their own label spacing and counters. Pass
 * `htmlFor` with the control's `id` so the label is programmatically tied to
 * it; without one the label still renders but only names the group visually.
 */
export interface FieldProps {
    label: React.ReactNode;
    htmlFor?: string;
    /** Marks the label "(optional)" in the muted tone. */
    optional?: boolean;
    help?: React.ReactNode;
    error?: React.ReactNode;
    className?: string;
    children: React.ReactNode;
}

export function Field({ label, htmlFor, optional, help, error, className, children }: FieldProps) {
    return (
        <div className={className}>
            <label htmlFor={htmlFor} className="mb-1.5 block text-xs font-medium text-muted-foreground">
                {label}
                {optional && <span className="font-normal"> (optional)</span>}
            </label>
            {children}
            {help && <FieldHelp>{help}</FieldHelp>}
            {error && (
                <p role="alert" className="mt-1 text-xs text-destructive">
                    {error}
                </p>
            )}
        </div>
    );
}

export function FieldHelp({ className, children }: { className?: string; children: React.ReactNode }) {
    return <div className={cn('mt-1 text-xs text-muted-foreground', className)}>{children}</div>;
}

/**
 * Help text with a live `n/max` counter.
 *
 * Turns destructive at the limit rather than past it, since the shared
 * schemas reject at `max + 1`: the warning should arrive while it can still
 * be acted on.
 */
export function CharacterCount({
    value,
    max,
    help,
}: {
    value: string | undefined;
    max: number;
    help?: React.ReactNode;
}) {
    const used = value?.length ?? 0;
    return (
        <span className="flex items-baseline justify-between gap-3">
            <span>{help}</span>
            <span className={cn('flex-shrink-0 tabular-nums', used >= max && 'text-destructive')}>
                {used}/{max}
            </span>
        </span>
    );
}
