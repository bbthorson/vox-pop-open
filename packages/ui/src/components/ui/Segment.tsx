'use client';

import { cn } from '../../lib/utils';

interface SegmentOption<T extends string> {
    value: T;
    label: string;
}

interface SegmentProps<T extends string> {
    options: SegmentOption<T>[];
    value: T;
    onChange: (value: T) => void;
    /** Optional class overrides for the outer pill row. */
    className?: string;
    /** Accessible label, used as the `aria-label` on the container. */
    ariaLabel?: string;
}

/**
 * Segmented control — a row of mutually-exclusive pills. Selected pill gets
 * the raised treatment; the rest are muted. Generic over the option value
 * type so callers keep narrow string-literal unions intact at the callsite.
 *
 * Used wherever a tab/view exposes a small (3–5) closed enum of choices:
 * reply-feed status filter (live/archived/all), read-state filter, future
 * People sort selector, future Performance status segment, etc. Keep this
 * primitive small and unopinionated — feature-specific layout (label
 * above, helper text below) is a caller concern.
 */
export function Segment<T extends string>({
    options,
    value,
    onChange,
    className,
    ariaLabel,
}: SegmentProps<T>) {
    return (
        <div
            role="radiogroup"
            aria-label={ariaLabel}
            className={cn(
                'inline-flex rounded-md border border-border p-0.5 bg-muted/30',
                className,
            )}
        >
            {options.map((o) => {
                const selected = value === o.value;
                return (
                    <button
                        key={o.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => onChange(o.value)}
                        className={cn(
                            'px-3 py-1 text-xs font-medium rounded transition-colors cursor-pointer',
                            selected
                                ? 'bg-background text-foreground shadow-sm'
                                : 'text-muted-foreground hover:text-foreground',
                        )}
                    >
                        {o.label}
                    </button>
                );
            })}
        </div>
    );
}
