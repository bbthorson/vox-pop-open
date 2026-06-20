import type { Config } from "tailwindcss";
import tailwindcssAnimate from 'tailwindcss-animate';
import { preset as voxPopPreset } from '@vox-pop/design-tokens/tailwind-preset';

/**
 * apps/public Tailwind config.
 *
 * Consumes the SAME shared preset as apps/web + apps/marketing
 * (@vox-pop/design-tokens/tailwind-preset) for design parity for free. Only
 * public-specific concerns live here: the `content` scan paths (which MUST
 * include the shared workspace packages whose class names ship to this app —
 * @vox-pop/ui + @vox-pop/embed-ui — so Tailwind doesn't tree-shake their
 * utilities), and the accordion keyframes used by the shadcn primitives.
 */
export default {
    darkMode: "class",
    presets: [voxPopPreset],
    content: [
        './src/components/**/*.{js,ts,jsx,tsx,mdx}',
        './src/app/**/*.{js,ts,jsx,tsx,mdx}',
        // Shared component packages ship pre-built dist with their own class
        // names — scan them so their utilities survive Tailwind's purge.
        '../../packages/ui/dist/**/*.{js,mjs}',
        '../../packages/embed-ui/dist/**/*.{js,mjs}',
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
