import js from "@eslint/js";
import tseslint from "typescript-eslint";

/**
 * ESLint config for `@vox-pop/web-auth`.
 *
 * Invariants (see specs/apps-public-split.md):
 *  - **Client-only / browser-safe**: this package owns the Firebase *client*
 *    SDK wiring, but must NOT import `firebase-admin` — the Admin SDK stays in
 *    apps/web (dev/seed/session routes only) so web-auth never drags the heavy
 *    server SDK into a browser bundle. See spec § Gotcha 2.
 *  - **No reaching "up" into apps/***: apps depend on this package, not the
 *    reverse.
 */
export default [
    {
        ignores: ["dist/", "node_modules/", "test/"],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["firebase-admin", "firebase-admin/*"],
                        message: "@vox-pop/web-auth is browser-safe and must not import firebase-admin — the Admin SDK stays in apps/web. See specs/apps-public-split.md § Gotcha 2."
                    },
                    {
                        group: [
                            "@/*",
                            "../../apps/**", "../apps/**", "**/apps/**",
                            "@vox-pop/web", "@vox-pop/web/*",
                        ],
                        message: "@vox-pop/web-auth must not import from apps/* — apps depend on this package, not the reverse. See specs/apps-public-split.md."
                    }
                ]
            }],
            "@typescript-eslint/no-explicit-any": "warn",
            "@typescript-eslint/no-unused-vars": ["warn", {
                argsIgnorePattern: "^_",
                varsIgnorePattern: "^_",
                caughtErrorsIgnorePattern: "^_",
            }],
        },
    },
];
