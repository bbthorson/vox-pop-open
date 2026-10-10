import { baseConfig } from "../../eslint-config/base.mjs";

/**
 * ESLint config for `@vox-pop/bff-client`.
 *
 * Invariants (see specs/apps-public-split.md):
 *  - **Firebase-free**: this is the shared BFF HTTP/data layer for BOTH
 *    apps/web (inbox) and apps/public (capture). Authenticated callers pass a
 *    token-getter (AuthPort); the package must never import a Firebase SDK, so
 *    anonymous public pages can pull the data layer without dragging it into
 *    their bundle. The one Firebase surface left — the FCM web-push client —
 *    lives in @vox-pop/web-auth.
 *  - **No reaching "up" into apps/***: packages are the foundation; apps depend
 *    on them, not the reverse.
 */
export default [
    {
        ignores: ["dist/", "node_modules/", "test/"],
    },
    ...baseConfig,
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
                        message: "@vox-pop/bff-client must stay Firebase-free — authenticated callers pass a token-getter (AuthPort). The FCM web-push client lives in @vox-pop/web-auth. See specs/apps-public-split.md."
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
        },
    },
];
