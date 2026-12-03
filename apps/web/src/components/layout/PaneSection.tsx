import React, { useId } from 'react';
import { MetaLabel } from '@vox-pop/ui/components/ui/meta-label';
import { cn } from '@vox-pop/ui/lib/utils';

/**
 * One labelled block of a detail pane: a `MetaLabel` heading, an optional
 * count beside it, then the body.
 *
 * The three detail panes (reply, prompt, contact) used three heading
 * treatments for the same job — `h4 font-semibold uppercase tracking-wider`,
 * `h3 text-sm font-medium`, and `h3 text-xs font-semibold uppercase` — so a
 * section label changed weight and case as the user moved between tabs. The
 * pane's own spacing (bordered bands vs. a spaced column) stays with the pane
 * via `className`; only the heading is shared.
 *
 * The section is labelled by its heading, so it lands in a screen reader's
 * landmark list by name.
 */
interface PaneSectionProps {
    title: React.ReactNode;
    /** Shown after the title, right-aligned, in tabular figures. */
    count?: number;
    /** Optional right-aligned action control in the section header. */
    action?: React.ReactNode;
    /** Hide the heading visually but keep it for assistive tech. */
    srOnlyTitle?: boolean;
    className?: string;
    children: React.ReactNode;
}

export function PaneSection({ title, count, action, srOnlyTitle = false, className, children }: PaneSectionProps) {
    const headingId = useId();
    return (
        <section aria-labelledby={headingId} className={className}>
            <div className={cn('mb-2 flex items-center justify-between gap-2', srOnlyTitle && 'sr-only')}>
                <MetaLabel as="h3" id={headingId}>
                    {title}
                </MetaLabel>
                {(count !== undefined || action) && (
                    <div className="flex items-center gap-2">
                        {count !== undefined && (
                            <span className="text-xs tabular-nums text-muted-foreground">{count}</span>
                        )}
                        {action}
                    </div>
                )}
            </div>
            {children}
        </section>
    );
}
