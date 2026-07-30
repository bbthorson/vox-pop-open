import { useColorScheme } from 'react-native';
import { themeFor, type ThemeColors } from '@/theme.generated';

/**
 * The active palette, following the OS scheme.
 *
 * Prefer a `className` — `bg-primary`, `text-muted-foreground` — over this.
 * Reach for it only where an API demands a color string rather than a class:
 * react-navigation's tab/header tints, lucide's `color`, `placeholderTextColor`,
 * ActivityIndicator.
 *
 * The narrowing is the point. React Native's `useColorScheme()` returns
 * `ColorSchemeName`, which includes `'unspecified'` — Android reports it when
 * the OS expresses no preference. Anything that isn't explicitly dark is light,
 * which is also what the `@media (prefers-color-scheme: dark)` block in
 * tokens.css does, so the CSS and JS halves of the palette agree.
 */
export function useThemeColors(): ThemeColors {
    return themeFor(useColorScheme() === 'dark' ? 'dark' : 'light');
}
