import type { Config } from "tailwindcss";
import tailwindcssAnimate from 'tailwindcss-animate';
import { preset as voxPopPreset } from '@vox-pop/design-tokens/tailwind-preset';

/**
 * apps/public Tailwind config.
 *
 * Consumes the SAME shared preset as apps/web
 * (@vox-pop/design-tokens/tailwind-preset) for design parity for free. Only
 * public-specific concerns live here: the `content` scan paths (which MUST
 * include the shared workspace packages whose class names ship to this app —
 * @vox-pop/ui + @vox-pop/brand-ui — so Tailwind doesn't tree-shake their
 * utilities), and the accordion keyframes used by the shadcn primitives.
 */
export default {
    darkMode: "class",
    presets: [voxPopPreset],
    content: [
        // One glob over all of src/, deliberately. The Astro migration left
        // these paths pointing at `./src/app/**` (deleted with the Next router)
        // and `./src/components/**`, so NOTHING under src/pages or src/layouts
        // was scanned and every utility used only in a .astro file was purged —
        // pt-12, md:pt-20, lg:text-6xl, divide-border, group-open:rotate-180 and
        // the rest of the marketing layout. Enumerating directories is what
        // broke; a single src-wide glob cannot rot the same way.
        './src/**/*.{astro,html,js,jsx,ts,tsx,md,mdx}',
        // Shared component packages ship pre-built dist with their own class
        // names — scan them so their utilities survive Tailwind's purge.
        '../../packages/ui/dist/**/*.{js,mjs}',
        '../../packages/brand-ui/dist/**/*.{js,mjs}',
        // Class strings shared by ui and brand-ui (META_LABEL_CLASS).
        '../../packages/design-tokens/src/classes.mjs',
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
