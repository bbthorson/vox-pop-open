import React from 'react';
import { cn } from '../utils/cn';
import { META_LABEL_CLASS } from '@vox-pop/design-tokens/classes';

type EditorialProps<T extends React.ElementType> = {
    as?: T;
    className?: string;
    children: React.ReactNode;
} & Omit<React.ComponentPropsWithoutRef<T>, 'as' | 'className' | 'children'>;

/**
 * The display sizes `EditorialDisplay` offers, each a named font size in the
 * shared Tailwind preset (`@vox-pop/design-tokens`). A heading picks one by
 * `size` rather than passing its own `text-[clamp(…)]`: three call sites used
 * to, no two alike, and the lint rule could not see them.
 *
 * Full literal class names, so Tailwind's content scan finds them.
 */
const DISPLAY_SIZE_CLASS = {
    /** Page and profile headings. 32–44px. */
    default: 'text-display',
    /** The public prompt hero: yields to the two dots on a short phone. 24–44px. */
    hero: 'text-display-hero',
    /**
     * The prompt hero for a long title (see `heroSizeFor`). A step down so
     * the question keeps to ~3 lines on a phone instead of 4–5. 20–36px.
     */
    heroLong: 'text-display-hero-long',
    /** Inside the embed's small iframe. 16–24px. */
    compact: 'text-display-compact',
} as const;

export type EditorialDisplaySize = keyof typeof DISPLAY_SIZE_CLASS;

/**
 * Titles longer than this take `heroLong`. The prompt page holds two dots, the
 * title, a two-line lede and a footer in one viewport, and on a 412×780 phone
 * that leaves the title about two lines at the `hero` size — roughly 40
 * characters (measured 2026-12-10). Prompt titles run up to 80.
 */
export const HERO_LONG_TITLE_CHARS = 40;

/** The display size for a prompt hero title of this text. */
export function heroSizeFor(title: string): EditorialDisplaySize {
    return title.length > HERO_LONG_TITLE_CHARS ? 'heroLong' : 'hero';
}

/**
 * Display-scale serif heading for public-page heroes.
 * Fluid size (see `size`), tight tracking, `ink-strong` color.
 */
export function EditorialDisplay<T extends React.ElementType = 'h1'>({
    as,
    size = 'default',
    className,
    children,
    ...rest
}: EditorialProps<T> & { size?: EditorialDisplaySize }) {
    const Component = (as || 'h1') as React.ElementType;
    return (
        <Component
            className={cn(
                'font-heading font-bold text-ink-strong',
                DISPLAY_SIZE_CLASS[size],
                'tracking-editorial leading-editorial',
                'max-w-prose',
                className
            )}
            {...rest}
        >
            {children}
        </Component>
    );
}

/**
 * Section title — serif, smaller than Display. Used for profile names, card titles.
 * Fluid 22–28px.
 */
export function EditorialTitle<T extends React.ElementType = 'h2'>({
    as,
    className,
    children,
    ...rest
}: EditorialProps<T>) {
    const Component = (as || 'h2') as React.ElementType;
    return (
        <Component
            className={cn(
                'font-heading font-bold text-ink-strong',
                'text-title',
                'tracking-editorial leading-editorial',
                className
            )}
            {...rest}
        >
            {children}
        </Component>
    );
}

/**
 * Lede paragraph — slightly larger than body, muted ink, relaxed leading.
 * Used under Display headings for prompt descriptions and creator bios.
 */
export function EditorialLede<T extends React.ElementType = 'p'>({
    as,
    className,
    children,
    ...rest
}: EditorialProps<T>) {
    const Component = (as || 'p') as React.ElementType;
    return (
        <Component
            className={cn(
                'font-sans text-ink-muted',
                'text-base md:text-lg leading-relaxed',
                'max-w-prose',
                className
            )}
            {...rest}
        >
            {children}
        </Component>
    );
}

/**
 * Meta label — small tracked caps in Arvo. Used for reply counts,
 * timestamps, "Share this prompt" style affordances.
 *
 * The editorial expression of `MetaLabel` (`packages/ui`), on the same tokens:
 * `tracking-meta`, and Courier Prime under `.register-marketing`. It keeps its
 * own markup only because brand-ui does not depend on `@vox-pop/ui`.
 */
export function EditorialMeta<T extends React.ElementType = 'span'>({
    as,
    className,
    children,
    ...rest
}: EditorialProps<T>) {
    const Component = (as || 'span') as React.ElementType;
    return (
        <Component
            // The shared meta-label treatment (design-tokens/classes) — the
            // same string ui's MetaLabel uses, so the two cannot drift.
            className={cn(META_LABEL_CLASS, 'text-xs text-ink-subtle', className)}
            {...rest}
        >
            {children}
        </Component>
    );
}
