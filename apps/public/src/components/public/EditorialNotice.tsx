import React from 'react';
import { cn } from '@vox-pop/ui/lib/utils';
import { DotMark, DotString, EditorialDisplay, EditorialLede } from '@vox-pop/brand-ui/static';

interface EditorialNoticeProps {
    /** Serif display headline. */
    title: string;
    /** Supporting lede copy. */
    children: React.ReactNode;
    /** Primary action — a link or button, rendered below the copy. */
    action?: React.ReactNode;
    className?: string;
}

/**
 * EditorialNotice — the shared frame for this app's full-page notices: the
 * handle 404, the prompt 404, and the error boundary.
 *
 * Keeps those pages in the editorial register (serif display, dot ornament,
 * warm-paper tokens) by composing the real primitives from
 * `@vox-pop/brand-ui/static`. That entry exists for this page: the package
 * barrel also carries `ReplyDot`/`ListenDot` and the recorder, which this frame
 * has no use for, so it used to inline copies of the typography classes and
 * hand-draw the dots instead — copies that drift.
 */
export function EditorialNotice({
    title,
    children,
    action,
    className,
}: EditorialNoticeProps) {
    return (
        <div
            className={cn(
                'mx-auto flex w-full max-w-editorial flex-1 flex-col items-center justify-center px-6 py-16 text-center',
                className,
            )}
        >
            {/* Two dots that never connected — the brand gesture, unresolved:
                ghost dots, and a dashed ("awaiting") string between them. */}
            <div className="mb-8 flex items-center gap-1" aria-hidden="true">
                <DotMark variant="ghost" tone="muted" className="h-8 w-8" />
                <DotString width={40} height={16} sag={6} tone="muted" dashed className="-mt-2" />
                <DotMark variant="ghost" tone="muted" className="h-8 w-8" />
            </div>

            <EditorialDisplay>{title}</EditorialDisplay>

            <EditorialLede className="mt-4 max-w-prose">{children}</EditorialLede>

            {action ? <div className="mt-8">{action}</div> : null}
        </div>
    );
}

/**
 * Shared pill styling for a notice's primary action, so the 404s and the error
 * boundary don't drift from each other. Applied to whatever element the caller
 * needs — a cross-origin `<a>`, a `next/link`, or a `<button>` for `reset()`.
 */
export const EDITORIAL_NOTICE_ACTION_CLASS =
    'inline-flex items-center rounded-full bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground shadow-md transition-colors hover:bg-primary/90';
