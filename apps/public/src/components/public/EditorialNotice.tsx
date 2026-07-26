import React from 'react';
import { cn } from '@vox-pop/ui/lib/utils';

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
 * Exists to keep those three pages in the editorial register (serif display,
 * dot ornament, warm-paper tokens) WITHOUT importing `@vox-pop/embed-ui`.
 * That package's barrel re-exports `ReplyDot`/`ListenDot`, which pull
 * `useState`/`useEffect`/`useRef` — so importing `DotMark` or `EditorialDisplay`
 * from it forces the whole page into a client component, and `not-found.tsx`
 * is a server component. Rather than pay a `'use client'` (and the embed-ui
 * bundle) on every error page, the typography classes are inlined here to
 * match `EditorialDisplay`/`EditorialLede` exactly, and the dot ornament is
 * two bordered circles.
 *
 * If embed-ui ever splits its presentational exports from its interactive
 * ones, this can go back to composing them.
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
            {/* Two dots that never connected — the brand gesture, unresolved.
                Mirrors DotMark's `ghost`/`muted` treatment. */}
            <div className="mb-8 flex items-center gap-3" aria-hidden="true">
                <span className="h-8 w-8 rounded-full border border-rule/60 bg-surface-sunken/40" />
                <span className="h-px w-8 bg-rule/40" />
                <span className="h-8 w-8 rounded-full border border-rule/60 bg-surface-sunken/40" />
            </div>

            {/* Matches EditorialDisplay. */}
            <h1 className="font-heading font-bold text-ink-strong text-[clamp(2rem,4vw+1rem,2.75rem)] tracking-editorial leading-editorial max-w-prose">
                {title}
            </h1>

            {/* Matches EditorialLede. */}
            <p className="mt-4 font-sans text-ink-muted text-base md:text-lg leading-relaxed max-w-prose">
                {children}
            </p>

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
