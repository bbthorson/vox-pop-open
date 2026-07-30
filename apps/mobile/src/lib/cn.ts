import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Merge class names, resolving Tailwind conflicts so the last one wins.
 *
 * The same helper as `@vox-pop/ui/lib/utils`, reimplemented here because that
 * module is banned by the import firewall (it lives alongside DOM code — see
 * README.md § Import firewall). It is three lines; the ban is not worth
 * relaxing for it.
 *
 * **twMerge is load-bearing on native, not a nicety.** react-native-css
 * resolves competing declarations by CSS specificity, and its final tiebreaker
 * is `Specificity.Order` — the rule's position in the compiled stylesheet, not
 * the position of the name in the `className` string (see
 * `react-native-css/.../utilities/specificity.js`). That matches how real CSS
 * behaves: `class="p-8 p-4"` and `class="p-4 p-8"` produce the same result.
 *
 * So the ordinary primitive contract — "my base classes, overridable by the
 * caller's `className`" — does not hold on its own. Without collapsing the
 * conflict here, whether a caller's `p-4` beats a base `p-8` is decided by the
 * order Tailwind happened to emit the two utilities. Passing both through
 * twMerge drops the loser before react-native-css ever sees it, which is what
 * makes the override deterministic.
 */
export function cn(...inputs: ClassValue[]): string {
    return twMerge(clsx(inputs));
}
