import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

/**
 * ESLint config for `@vox-pop/audio-rendition`.
 *
 * The import ban here is stricter than telephony's and for a different reason.
 * Telephony bans `firebase-admin` because its data layer belongs behind the BFF.
 * This service bans it because the whole point of the port was to *remove* it:
 * the Firebase Function this replaces used `admin.storage()` for its cache, and
 * that is now the `RenditionCache` port with a `@google-cloud/storage` binding —
 * one line to swap for R2 (migration spec § 8.2). Re-adding `firebase-admin`
 * would quietly undo that.
 *
 * `@vox-pop/*` is banned too, which is unusual in this monorepo and deliberate:
 * this deployable has no workspace dependencies at all, so its container builds
 * without the rest of the tree mattering. That isolation is the property that
 * makes it cheap to keep on Cloud Run while everything else leaves.
 */
export default [
    {
        ignores: ["dist/", "node_modules/"],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        languageOptions: {
            globals: {
                ...globals.node,
            },
        },
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: [
                            "firebase-admin",
                            "firebase-admin/*",
                            "firebase-functions",
                            "firebase-functions/*",
                        ],
                        message:
                            "The point of this service is that it has no Firebase dependency. Storage goes through lib/rendition-cache.ts, whose binding swaps to R2 (see specs/future/cloudflare-migration.md § 8.2).",
                    },
                    {
                        group: [
                            "@vox-pop/*",
                            "apps/*",
                            "../../apps/**",
                            "../../packages/**",
                        ],
                        message:
                            "audio-rendition has no workspace dependencies on purpose — that is what keeps its container standalone. See esbuild.config.mjs.",
                    },
                ],
            }],
            "@typescript-eslint/no-explicit-any": "warn",
            "@typescript-eslint/no-unused-vars": [
                "warn",
                {
                    argsIgnorePattern: "^_",
                    varsIgnorePattern: "^_",
                    caughtErrorsIgnorePattern: "^_",
                },
            ],
        },
    },
];
