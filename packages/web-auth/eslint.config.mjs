import { baseConfig } from "../../eslint-config/base.mjs";

/**
 * ESLint config for `@vox-pop/web-auth`.
 *
 * Invariants (see specs/apps-public-split.md):
 *  - **Client-only / browser-safe**: this package owns the FCM web-push
 *    client (`firebase/app` + `firebase/messaging`), but must NOT import
 *    `firebase-admin` — a server SDK in a browser bundle, and one that does
 *    not run on workerd. Nothing in the repo uses it any more; the ban is a
 *    regression guard.
 *  - **No reaching "up" into apps/***: apps depend on this package, not the
 *    reverse.
 */
export default [
    {
        ignores: ["dist/", "node_modules/", "test/"],
    },
    ...baseConfig,
    {
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["firebase-admin", "firebase-admin/*"],
                        message: "@vox-pop/web-auth is browser-safe and must not import firebase-admin (a server SDK that is banned repo-wide). See specs/apps-public-split.md § Gotcha 2."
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
        },
    },
];
