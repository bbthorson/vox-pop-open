import * as React from 'react';
import { X } from 'lucide-react';

import { cn } from '../../lib/utils';

/**
 * A pill for a short piece of data: a tag, an insight, a filter.
 *
 * Three behaviours, one look:
 * - `static` — just text (an insight like "Positive").
 * - `removable` — the **whole chip** is the clear control, with a trailing X.
 *   A 12px X on its own was the only hit target before, which is too small to
 *   tap reliably; the chip already reads as one object, so it acts as one.
 * - `toggle` — an on/off filter, exposed as `aria-pressed`.
 *
 * Replaces `RemovableChip` and four hand-built pills (contact tags, reply
 * insights, the reply row's prompt pill, the inbox's prompt-scope chip), which
 * had four paddings and three hover colors between them. Height matches
 * `Badge` (same padding, a transparent 1px border), so a chip beside a badge
 * lines up.
 */

type ChipTone = 'neutral' | 'primary';

const BASE =
    'inline-flex max-w-full items-center gap-1 rounded-full border border-transparent px-2.5 py-0.5 text-xs font-medium';

const TONE: Record<ChipTone, string> = {
    neutral: 'bg-muted text-muted-foreground',
    primary: 'bg-primary/10 text-primary',
};

const INTERACTIVE =
    'cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50';

const HOVER: Record<ChipTone, string> = {
    neutral: 'hover:bg-primary/10 hover:text-foreground',
    primary: 'hover:bg-primary/20',
};

interface ChipCommon {
    tone?: ChipTone;
    className?: string;
    children: React.ReactNode;
}

export type ChipProps =
    | (ChipCommon & { variant?: 'static' } & Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'>)
    | (ChipCommon & {
          variant: 'removable';
          onRemove: (event: React.MouseEvent<HTMLButtonElement>) => void;
          /** What pressing it does — "Remove tag news". Required: the X alone names nothing. */
          removeLabel: string;
      } & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'onClick' | 'aria-label'>)
    | (ChipCommon & {
          variant: 'toggle';
          pressed: boolean;
          /** Gets the click too, so a chip inside a clickable row can stop propagation. */
          onPressedChange: (pressed: boolean, event: React.MouseEvent<HTMLButtonElement>) => void;
      } & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'onClick' | 'aria-pressed'>);

export function Chip(props: ChipProps) {
    if (props.variant === 'removable') {
        const { variant: _v, tone = 'neutral', className, children, onRemove, removeLabel, type = 'button', ...rest } = props;
        return (
            <button
                type={type}
                onClick={onRemove}
                aria-label={removeLabel}
                title={removeLabel}
                className={cn(BASE, TONE[tone], INTERACTIVE, HOVER[tone], 'pr-1.5', className)}
                {...rest}
            >
                <span className="truncate">{children}</span>
                <X className="h-3 w-3 flex-shrink-0" aria-hidden="true" />
            </button>
        );
    }

    if (props.variant === 'toggle') {
        const { variant: _v, tone = 'neutral', className, children, pressed, onPressedChange, type = 'button', ...rest } = props;
        return (
            <button
                type={type}
                aria-pressed={pressed}
                onClick={(event) => onPressedChange(!pressed, event)}
                className={cn(
                    BASE,
                    INTERACTIVE,
                    pressed ? 'bg-primary/15 text-primary hover:bg-primary/20' : cn(TONE[tone], HOVER[tone]),
                    className,
                )}
                {...rest}
            >
                {children}
            </button>
        );
    }

    const { variant: _v, tone = 'neutral', className, children, ...rest } = props;
    return (
        <span className={cn(BASE, TONE[tone], className)} {...rest}>
            {children}
        </span>
    );
}
