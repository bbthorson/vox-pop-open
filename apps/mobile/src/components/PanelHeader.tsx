import React from 'react';
import { cn } from '@/lib/cn';
import { Text, View } from '@/tw';

export interface PanelHeaderProps {
    /** Panel title, rendered small-caps and tracked for workspace density. */
    title?: string;
    /**
     * Leading slot — {@link PanelSearch} on a list screen. Unlike web this is
     * never a back button: mobile pushes routes rather than swapping panes, so
     * the back affordance is the native `Stack.Screen` header's, not ours.
     */
    left?: React.ReactNode;
    /** Trailing slot — the screen's {@link PanelFilter} pickers, or an action. */
    right?: React.ReactNode;
    children?: React.ReactNode;
    className?: string;
}

/**
 * Port of `apps/web/src/components/layout/PanelHeader.tsx` — the bar above
 * every list screen. A pure `left | title | right` layout that knows nothing
 * about what fills the slots.
 *
 * It used to carry a bespoke `search` prop, with the filter pickers in a
 * `ListControls` row beneath. Folding search into the leading slot and the
 * pickers into the trailing one deleted that row: the tab navigator's header,
 * a bar holding only a search field, and a bar holding only pickers were three
 * bars of chrome before the first voicemail, on the narrowest surface the app
 * ships to. Now there are two.
 *
 * **Two web-only things are gone.** `sticky top-0` + `backdrop-blur`: a
 * `FlatList` header scrolls with its content unless it is a sibling of the
 * list, which is how this is meant to be mounted, so stickiness is a layout
 * decision at the call site rather than a property of the bar. And the
 * background is opaque `bg-background`, because there is no backdrop filter to
 * blur through on Android — a translucent bar there just shows the rows
 * underneath at full contrast.
 *
 * **One token substitution:** web's title is `font-heading` (Arvo). Mobile
 * ships no font binaries — `global.css` maps the font stack to system faces —
 * so `font-heading` would resolve to nothing. The weight and tracking carry
 * the same emphasis.
 *
 * **The title is usually omitted here.** The tab navigator's own header already
 * names the surface, so the tab screens pass no `title` and spend the width on
 * the pickers instead. Web has no such second header, which is why its panels
 * do title this bar. The slot stays for screens mounted outside the tabs.
 */
export function PanelHeader({ title, left, right, children, className }: PanelHeaderProps) {
    return (
        <View
            className={cn(
                'h-12 flex-row items-center gap-3 border-b border-border bg-background px-4',
                className,
            )}
        >
            {left}
            {title != null && (
                <Text
                    className="flex-1 text-panel-title font-bold uppercase tracking-wider text-foreground/85"
                    numberOfLines={1}
                >
                    {title}
                </Text>
            )}
            {children}
            {right != null && (
                <View
                    className={cn(
                        'shrink flex-row items-center justify-end gap-2',
                        // With no title to absorb the slack, the trailing
                        // cluster takes it, so the pickers sit at the edge
                        // rather than beside the magnifier.
                        title == null && 'flex-1',
                    )}
                >
                    {right}
                </View>
            )}
        </View>
    );
}
