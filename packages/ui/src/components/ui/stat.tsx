import * as React from 'react';

import { cn } from '../../lib/utils';

/**
 * One number with its label: "Replies 12", "Reply rate —".
 *
 * Lifted out of `PromptDetailPanel`'s local `Metric`. Pass `value={null}` when
 * the number is not known and it renders an em dash — not "0", which is a claim
 * about the number, and not an empty box, which reads as a rendering bug.
 */
export interface StatProps {
    label: string;
    value: React.ReactNode | null;
    hint?: React.ReactNode;
    className?: string;
}

export function Stat({ label, value, hint, className }: StatProps) {
    const unknown = value === null || value === undefined;
    return (
        <div className={cn('rounded-lg border border-border p-3', className)}>
            <div className="text-xs text-muted-foreground">{label}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums" aria-label={unknown ? `${label} unknown` : undefined}>
                {unknown ? '—' : value}
            </div>
            {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
        </div>
    );
}
