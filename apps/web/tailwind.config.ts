import type { Config } from "tailwindcss";
import tailwindcssAnimate from 'tailwindcss-animate';
import { preset as voxPopPreset } from '@vox-pop/design-tokens/tailwind-preset';

/**
 * apps/web Tailwind config.
 *
 * The bulk of the theme — colors, fonts, radii, shadows, the editorial
 * max-width / letter-spacing / line-height keys — lives in the shared
 * preset at `@vox-pop/design-tokens/tailwind-preset`. The preset maps
 * the CSS variables defined in `@vox-pop/design-tokens/tokens.css`
 * (imported by `app/globals.css` once) to Tailwind theme keys. This
 * keeps the design system consistent between apps/web (Next.js) and
 * apps/embed (future Vite app), which consume the same preset.
 *
 * This file extends the preset with apps/web-specific concerns only:
 *   - `content` paths (which files Tailwind's JIT scans)
 *   - Radix accordion keyframes/animations (used by shadcn primitives
 *     in apps/web; apps/embed doesn't ship them)
 *   - The `tailwindcss-animate` plugin (for the same shadcn surfaces)
 */
export default {
    darkMode: "class",
    presets: [voxPopPreset],
    content: [
        './src/components/**/*.{js,ts,jsx,tsx,mdx}',
        './src/app/**/*.{js,ts,jsx,tsx,mdx}',
        // `@vox-pop/brand-ui` source — Tailwind's JIT scans for class names
        // (regex-greps the files), so we point at src rather than the
        // built dist. PR 3 of the embed carve-out moved ReplyDot,
        // ListenDot, DotMark, DotPair, HairlineRipple, MergedDotSuccess,
        // PromptCard, and typography into this package.
        '../../packages/brand-ui/src/**/*.{ts,tsx}',
        // Class strings shared by ui and brand-ui (META_LABEL_CLASS).
        '../../packages/design-tokens/src/classes.mjs',
        // `@vox-pop/ui` source — the shadcn/Radix primitives + brand helpers
        // extracted out of apps/web (Phase 1 of the apps/public split). JIT
        // regex-greps source, so point at src, not the built dist.
        '../../packages/ui/src/**/*.{ts,tsx}',
    ],
    theme: {
        extend: {
            keyframes: {
                'accordion-down': {
                    from: {
                        height: '0'
                    },
                    to: {
                        height: 'var(--radix-accordion-content-height)'
                    }
                },
                'accordion-up': {
                    from: {
                        height: 'var(--radix-accordion-content-height)'
                    },
                    to: {
                        height: '0'
                    }
                }
            },
            animation: {
                'accordion-down': 'accordion-down 0.2s ease-out',
                'accordion-up': 'accordion-up 0.2s ease-out'
            }
        }
    },
    plugins: [tailwindcssAnimate],
} satisfies Config;
