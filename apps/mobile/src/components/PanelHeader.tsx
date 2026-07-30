import React from 'react';
import { cn } from '@/lib/cn';
import { Text, View } from '@/tw';
import { PanelSearchInput, type PanelSearchControl } from './PanelSearchInput';

export interface PanelHeaderProps {
    /** Panel title, rendered small-caps and tracked for workspace density. */
    title?: string;
    /** Left content (a back affordance, a filter toggle). */
    left?: React.ReactNode;
    /** Right content (a count, an action). */
    right?: React.ReactNode;
    /**
     * Optional search field. Search is universal across the dashboard tabs, so
     * it lives here rather than in the per-tab controls row; the filter/sort
     * pickers stay in {@link ListControls} below.
     */
    search?: PanelSearchControl;
    children?: React.ReactNode;
    className?: string;
}

/**
 * Port of `apps/web/src/components/layout/PanelHeader.tsx` — the bar above
 * every list panel.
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
 * Search collapses the title when active: at 360dp there is not room for a
 * title, a search field, and an action, and the field is what the user came
 * for. Web hides nothing because it has the width.
 */
export function PanelHeader({
    title,
    left,
    right,
    search,
    children,
    className,
}: PanelHeaderProps) {
    const hasSearch = search != null;

    return (
        <View
            className={cn(
                'h-12 flex-row items-center gap-3 border-b border-border bg-background px-4',
                className,
            )}
        >
            {left}
            {title != null && !hasSearch && (
                <Text
                    className="flex-1 text-[13px] font-bold uppercase tracking-wider text-foreground/85"
                    numberOfLines={1}
                >
                    {title}
                </Text>
            )}
            {children}
            {hasSearch && <PanelSearchInput {...search} />}
            {right != null && <View className="flex-row items-center gap-1">{right}</View>}
        </View>
    );
}
