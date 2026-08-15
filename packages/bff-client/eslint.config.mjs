import js from "@eslint/js";
import tseslint from "typescript-eslint";

/**
 * ESLint config for `@vox-pop/bff-client`.
 *
 * Invariants (see specs/apps-public-split.md):
 *  - **Firebase-free**: this is the shared core-api HTTP/data layer for BOTH
 *    apps/web (inbox) and apps/public (capture). Authenticated callers pass a
 *    token-getter (AuthPort); the package must never import a Firebase SDK, so
 *    anonymous public profile pages can pull the data layer without dragging
 *    Firebase into their bundle. Firebase lives in @vox-pop/web-auth / apps.
 *  - **No reaching "up" into apps/***: packages are the foundation; apps depend
 *    on them, not the reverse.
 */
export default [
    {
        ignores: ["dist/", "node_modules/", "test/"],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        languageOptions: {
            globals: {
                process: "readonly",
                fetch: "readonly",
                URL: "readonly",
                console: "readonly",
            },
        },
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["firebase", "firebase/*", "firebase-admin", "firebase-admin/*"],
                        message: "@vox-pop/bff-client must stay Firebase-free — authenticated callers pass a token-getter (AuthPort). Firebase bindings live in @vox-pop/web-auth or the apps. See specs/apps-public-split.md."
                    },
                    {
                        group: [
                            "@/*",
                            "../../apps/**", "../apps/**", "**/apps/**",
                            "@vox-pop/web", "@vox-pop/web/*",
                            "@vox-pop/web-auth", "@vox-pop/web-auth/*",
                        ],
                        message: "@vox-pop/bff-client must not import from apps/* or @vox-pop/web-auth — it is the lower layer that web-auth and the apps depend on. See specs/apps-public-split.md § Gotcha 1."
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
