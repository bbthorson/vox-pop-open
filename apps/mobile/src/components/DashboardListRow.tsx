import React from 'react';
import { cn } from '@/lib/cn';
import { Pressable, Text, View } from '@/tw';

export interface DashboardListRowProps {
    /** Selected state — applies the primary left rail and the accent tint. */
    isSelected?: boolean;
    /** Press handler. Omit for a non-interactive row. */
    onSelect?: () => void;
    /**
     * Long-press handler — the touch idiom for a row's secondary actions (open
     * an `ActionSheet`). Needs `onSelect` too: a row with no primary action
     * renders as a plain `View`, which cannot be pressed at all.
     */
    onLongPress?: () => void;
    /** Left content slot (avatar, icon, unread dot). */
    leftSlot?: React.ReactNode;
    /** Primary title line. Text-like — it is rendered inside a `<Text>`. */
    title?: React.ReactNode;
    /** Inline pills beside the title (status badges). Siblings of the title, not children. */
    titleBadges?: React.ReactNode;
    /** Secondary line beneath the title. */
    metaLine?: React.ReactNode;
    /** Optional extra row beneath the meta line (transcription, sentiment bar). */
    extraRow?: React.ReactNode;
    /** Right content slot (chevron, action menu, duration). */
    rightSlot?: React.ReactNode;
    /**
     * Row emphasis variant.
     * - `default` — normal row
     * - `subtle` — dims the row (archived / inactive)
     * - `unread` — soft muted background marking unread/new items
     */
    emphasis?: 'default' | 'subtle' | 'unread';
    /** Lines to clamp the title at. `0` disables clamping. */
    titleLines?: number;
    testID?: string;
    className?: string;
    /** Escape hatch for compositions needing custom content in the body column. */
    children?: React.ReactNode;
}

/**
 * The canonical list row for every dashboard tab — Prompts, Replies and
 * Relationships all render this. Centralizing padding, the divider, and the
 * selected/unread treatment is what makes rows across the three tabs read as
 * siblings even where their slot contents diverge.
 *
 * Port of `apps/web/src/components/layout/DashboardListRow.tsx`. The layout,
 * the token choices, and the slot contract are deliberately identical; what
 * changed is everything that only made sense with a pointer and a keyboard.
 *
 * **Dropped from the web version, on purpose:**
 * - `role="button"` / `tabIndex` / Enter-Space activation — `Pressable` carries
 *   the role and the activation natively, and reports itself to TalkBack.
 * - Arrow-key sibling traversal. It exists on web so a keyboard user can scan
 *   a list without tabbing through every play button and menu inside it. There
 *   are no arrow keys here, and its DOM-walking implementation
 *   (`parentElement` + `querySelectorAll('[role="button"]')`) has no analogue.
 * - `hover:` and `focus-visible:` states. Touch has neither; the press feedback
 *   below replaces the hover tint.
 *
 * **Kept, and worth keeping:** selection always reserves its 2px left rail
 * (`border-l-2 border-l-transparent` → `border-l-primary`), so selecting a row
 * cannot shift its contents sideways.
 */
export function DashboardListRow({
    isSelected = false,
    onSelect,
    onLongPress,
    leftSlot,
    title,
    titleBadges,
    metaLine,
    extraRow,
    rightSlot,
    emphasis = 'default',
    titleLines = 1,
    testID,
    className,
    children,
}: DashboardListRowProps) {
    const rowClass = cn(
        'w-full flex-row items-center gap-3 border-b border-l-2 border-border/50 border-l-transparent px-4 py-3',
        // Selection and hover are *tints* of --accent, not the raw token.
        // `--accent` is the brand golden orange (35 100% 50%), not the muted
        // highlight shadcn's `bg-accent` normally means, so filling the row
        // with it put `text-muted-foreground` metadata at 2.16:1 — selecting a
        // row made it harder to read than leaving it alone.
        //
        // Measured against the tokens (light theme):
        //   muted-foreground on background (unselected baseline) 4.60
        //   muted-foreground on accent/15  (selected)            4.22
        //   muted-foreground on accent     (before)              2.16
        // Dark theme is more forgiving: accent/15 gives 5.30.
        //
        // Selection stays legible because the 2px `border-l-primary` rail —
        // not the fill — is what actually signals it.
        isSelected
            ? 'border-l-primary bg-accent/15'
            : emphasis === 'unread' && 'bg-muted/50',
        emphasis === 'subtle' && 'opacity-60',
        className,
    );

    // Note the absent `min-w-0` / `flex-shrink-0` the web row carries. Yoga
    // already defaults `flexShrink: 0` and `minWidth: 0`, which is the
    // behaviour those classes exist to restore in a browser. Writing them here
    // would be noise that implies a problem native doesn't have.
    const body = (
        <>
            {leftSlot != null && <View>{leftSlot}</View>}
            <View className="flex-1">
                {(title != null || titleBadges != null) && (
                    <View className="flex-row items-center gap-2">
                        {title != null && (
                            <Text
                                className="flex-1 text-sm font-medium text-foreground"
                                // `numberOfLines`, not `line-clamp-1`: clamping
                                // is a Text prop on RN, and the CSS property
                                // has no native equivalent.
                                numberOfLines={titleLines > 0 ? titleLines : undefined}
                            >
                                {title}
                            </Text>
                        )}
                        {titleBadges}
                    </View>
                )}
                {metaLine != null && <View className="mt-1">{metaLine}</View>}
                {extraRow != null && <View className="mt-1.5">{extraRow}</View>}
                {children}
            </View>
            {rightSlot != null && (
                <View className="flex-row items-center gap-1">{rightSlot}</View>
            )}
        </>
    );

    if (!onSelect) {
        return (
            <View className={rowClass} testID={testID}>
                {body}
            </View>
        );
    }

    return (
        <Pressable
            accessibilityRole="button"
            onPress={onSelect}
            onLongPress={onLongPress}
            testID={testID}
            // `active:` — not Pressable's `style={({pressed}) => …}` callback.
            // react-native-css reads `className` only when it is a string
            // (`typeof source === "string"` in native/react/rules.js); hand it
            // a function and it silently applies nothing at all. The library
            // tracks press state itself and compiles `active:` to it, so the
            // static class is both the working option and the idiomatic one.
            //
            // Unconditional even on selected rows: toggling a pressable-state
            // class in or out after mount resets the component's style state
            // and remounts its children (the library warns about exactly
            // this). `active:` outranks the plain selected background by
            // pseudo-class specificity, so a selected row still dips on press.
            className={cn(rowClass, 'active:bg-accent/10')}
        >
            {body}
        </Pressable>
    );
}
