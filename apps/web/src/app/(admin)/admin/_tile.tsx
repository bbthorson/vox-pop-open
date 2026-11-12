import { cn } from '@vox-pop/ui/lib/utils';

/**
 * One Overview counter. `alarm` renders a non-zero number in the destructive
 * tone. Shared by the pipeline and volume bands so the two read as one screen.
 *
 * Prefixed `_` so Next treats the file as private and does not route it.
 */
export function Tile({ label, value, hint, alarm }: {
    label: string;
    value: number;
    hint?: string;
    alarm?: boolean;
}) {
    return (
        <div className="rounded-md border border-border bg-card px-4 py-3">
            <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
            <div
                className={cn(
                    'mt-1 font-heading text-2xl',
                    alarm && value > 0 ? 'text-destructive' : 'text-foreground',
                )}
            >
                {value}
            </div>
            {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
        </div>
    );
}
