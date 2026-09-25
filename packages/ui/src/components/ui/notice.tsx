import * as React from 'react';
import { X } from 'lucide-react';

import { cn } from '../../lib/utils';

/**
 * An inline message box: an error, a warning, a state the page is in, or a
 * next step.
 *
 * Replaces `ErrorBanner` (whose `error` color classes were never generated —
 * the preset has no `error` color) and four hand-built boxes that each picked
 * their own padding, border strength and dismiss button.
 *
 * Tones map to tokens, never raw colors. Text stays `text-foreground` in every
 * tone: a tinted fill with tinted text (the old "Set your handle" box was
 * warning-on-warning) fails contrast for the body copy. The tone shows in the
 * border, the fill and the title.
 *
 * `role`: `destructive` announces as an alert; everything else is `status`, so
 * a screen reader hears it without being interrupted.
 */
export type NoticeTone = 'neutral' | 'primary' | 'warning' | 'destructive';

const TONE: Record<NoticeTone, { box: string; title: string }> = {
    neutral: { box: 'border-border bg-muted/50', title: 'text-foreground' },
    primary: { box: 'border-primary/30 bg-primary/5', title: 'text-primary' },
    warning: { box: 'border-warning/40 bg-warning/10', title: 'text-foreground' },
    destructive: { box: 'border-destructive/30 bg-destructive/5', title: 'text-destructive' },
};

export interface NoticeProps {
    tone?: NoticeTone;
    title?: React.ReactNode;
    /** Heading level/element for the title. Defaults to a `p`. */
    titleAs?: React.ElementType;
    titleId?: string;
    icon?: React.ReactNode;
    /** A button or link under the body. */
    action?: React.ReactNode;
    onDismiss?: () => void;
    dismissLabel?: string;
    className?: string;
    children?: React.ReactNode;
    'data-testid'?: string;
}

export function Notice({
    tone = 'neutral',
    title,
    titleAs: TitleTag = 'p',
    titleId,
    icon,
    action,
    onDismiss,
    dismissLabel = 'Dismiss',
    className,
    children,
    'data-testid': testId,
}: NoticeProps) {
    const styles = TONE[tone];
    return (
        <div
            role={tone === 'destructive' ? 'alert' : 'status'}
            className={cn('relative flex items-start gap-3 rounded-lg border p-4 text-sm', styles.box, className)}
            data-testid={testId}
        >
            {icon && <span className={cn('mt-0.5 flex-shrink-0 [&_svg]:h-4 [&_svg]:w-4', styles.title)}>{icon}</span>}
            <div className={cn('min-w-0 flex-1', onDismiss && 'pr-6')}>
                {title && (
                    <TitleTag id={titleId} className={cn('font-medium', styles.title)}>
                        {title}
                    </TitleTag>
                )}
                {children && <div className={cn('text-foreground', title && 'mt-1')}>{children}</div>}
                {action && <div className="mt-3">{action}</div>}
            </div>
            {onDismiss && (
                <button
                    type="button"
                    onClick={onDismiss}
                    aria-label={dismissLabel}
                    className="absolute right-2 top-2 inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-primary/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                    <X className="h-4 w-4" aria-hidden="true" />
                </button>
            )}
        </div>
    );
}
