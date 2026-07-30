/**
 * Tailwind v4 is CSS-first: the theme lives in `src/styles/*.css`, not in a
 * `tailwind.config.js`. apps/web is still on Tailwind v3 with its own config —
 * the two majors coexist because npm keeps v4 nested under apps/mobile.
 *
 * autoprefixer is unnecessary: Expo runs lightningcss, which handles prefixing.
 * postcss itself ships with Expo.
 */
export default {
    plugins: {
        '@tailwindcss/postcss': {},
    },
};
