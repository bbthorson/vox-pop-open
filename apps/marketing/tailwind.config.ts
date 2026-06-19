import type { Config } from "tailwindcss";
import tailwindcssAnimate from 'tailwindcss-animate';
import { preset as voxPopPreset } from '@vox-pop/design-tokens/tailwind-preset';

/**
 * apps/marketing Tailwind config.
 *
 * Consumes the SAME shared preset as apps/web (@vox-pop/design-tokens/
 * tailwind-preset), so the marketing site has design parity with the app for
 * free — colors, fonts, radii, shadows, editorial keys all come from the
 * preset's mapping of the CSS variables in @vox-pop/design-tokens/tokens.css
 * (imported once by app/globals.css).
 *
 * Only marketing-specific concerns live here: the `content` scan paths and the
 * accordion keyframes / animate plugin used by the shadcn primitives copied in
 * from apps/web (button, card).
 */
export default {
    darkMode: "class",
    presets: [voxPopPreset],
    content: [
        './src/components/**/*.{js,ts,jsx,tsx,mdx}',
        './src/app/**/*.{js,ts,jsx,tsx,mdx}',
    ],
    theme: {
        extend: {
            keyframes: {
                'accordion-down': {
                    from: { height: '0' },
                    to: { height: 'var(--radix-accordion-content-height)' },
                },
                'accordion-up': {
                    from: { height: 'var(--radix-accordion-content-height)' },
                    to: { height: '0' },
                },
            },
            animation: {
                'accordion-down': 'accordion-down 0.2s ease-out',
                'accordion-up': 'accordion-up 0.2s ease-out',
            },
        },
    },
    plugins: [tailwindcssAnimate],
} satisfies Config;
