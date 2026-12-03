import React from 'react';
import { cn } from '@vox-pop/ui/lib/utils';

interface PanelHeaderProps {
    /** Panel title. Rendered per {@link PanelHeaderProps.titleAs}. */
    title?: string;
    /**
     * What the title *is*, which decides how it is set.
     *
     * - `label` (default) — a section name: "Inbox", "Prompts". Arvo small-caps
     *   tracked, the workspace-density treatment.
     * - `instance` — the name of the thing on screen: a caller, a contact, a
     *   prompt's title. Sentence case, because uppercasing a proper noun shouts
     *   it ("SARAH CHEN") and mangles anything already cased. The small-caps
     *   treatment was designed for labels drawn from a fixed vocabulary; an
     *   instance title is arbitrary user text and has to be left as written.
     *   apps/mobile gets this for free — its detail titles are native
     *   `Stack.Screen` headers, which never uppercased.
     */
    titleAs?: 'label' | 'instance';
    /**
     * Leading slot. A list panel puts {@link PanelSearch} here; a detail panel
     * puts its back button here. The two never collide: below `md` the
     * workspace is single-pane, so a panel is either the list or the detail,
     * and above `md` each panel owns its own header (the back button is
     * `md:hidden` anyway). One position, one meaning per screen.
     */
    left?: React.ReactNode;
    /**
     * Trailing slot — the panel's actions. Lists put their {@link PanelFilter}
     * picker here; details put archive/share/restore here.
     */
    right?: React.ReactNode;
    /** Semantic element for the panel title. Default `span`; list panels pass `h1`. */
    headingLevel?: 'h1' | 'h2' | 'span';
    /** Additional children rendered inside the header */
    children?: React.ReactNode;
    className?: string;
}

/**
 * Consistent panel header bar used across all three-pane layouts.
 * Uniform h-12 height, sticky positioning, dense-pro register.
 *
 * A pure `left | title | right` layout with no knowledge of what fills the
 * slots. It used to carry a bespoke `search` prop — the one control important
 * enough to be hard-coded into the bar — while filters and sorts lived in a
 * second row (`ListControls`) below it. Folding search into the leading slot
 * and the pickers into the trailing one costs the bar nothing and buys back
 * that whole second row: three stacked bars of chrome above the first list
 * item became two.
 *
 * The title uses font-heading (Arvo) at a small tracked size — a subtle
 * nod to the editorial brand on public pages without sacrificing dashboard
 * density. Not intended to be editorial — stays within the workspace token set.
 */
export function PanelHeader({
    title,
    titleAs = 'label',
    headingLevel = 'span',
    left,
    right,
    children,
    className,
}: PanelHeaderProps) {
    const TitleTag = headingLevel;
    return (
        <div
            className={cn(
                'h-12 px-4 border-b border-border bg-background/95 backdrop-blur sticky top-0 z-10 flex items-center gap-3 shrink-0',
                className
            )}
        >
            {left}
            {/* `flex-1` rather than the old `ml-auto` on the trailing cluster:
                the title is what should absorb the slack, so a long one
                truncates instead of shoving the actions off the bar, and a
                short one still pushes them to the edge. When search is open the
                panel drops the title entirely and the field takes the space. */}
            {title && (
                <TitleTag
                    className={cn(
                        'flex-1 font-heading font-bold text-foreground/85 min-w-0 truncate',
                        titleAs === 'label'
                            ? 'text-[0.8125rem] uppercase tracking-[0.08em]'
                            : 'text-sm',
                    )}
                >
                    {title}
                </TitleTag>
            )}
            {children}
            {right && (
                <div className={cn('flex items-center gap-1 flex-shrink-0', !title && 'ml-auto')}>
                    {right}
                </div>
            )}
        </div>
    );
}
