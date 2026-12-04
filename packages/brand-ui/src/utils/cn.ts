import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';
import { FONT_SIZE_NAMES } from '@vox-pop/design-tokens/font-sizes';

/**
 * `twMerge` taught the preset's added font sizes (`text-display`, `text-2xs`,
 * …). Plain `twMerge` reads an unknown `text-*` as a colour, so
 * `text-display text-ink-strong` would lose one of the two. The names come
 * from `@vox-pop/design-tokens/font-sizes`; see its header.
 */
const twMerge = extendTailwindMerge({ extend: { theme: { text: [...FONT_SIZE_NAMES] } } });

/**
 * Tailwind className merge — same `cn` helper apps/web uses, copied
 * into the package so brand-ui doesn't depend on apps/web's `@/lib/utils`.
 * Behavior is byte-identical (clsx → twMerge composition).
 */
export function cn(...inputs: ClassValue[]) {
    return twMerge(clsx(inputs));
}
