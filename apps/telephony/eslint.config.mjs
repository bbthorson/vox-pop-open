import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

/**
 * ESLint config for `@vox-pop/telephony`.
 *
 * Tier-2 dependency arrow: telephony must not import from `apps/web/`,
 * `apps/mobile/`, or `apps/core-api/`. Cross-tier communication is
 * HTTP only — telephony calls core-api over the network for the
 * canonical call-forwarding data, matching the same pattern apps/web
 * uses.
 *
 * Twilio integration (the whole point of this service) is allowed.
 * Firebase Admin is NOT used directly — the data layer lives in
 * core-api per the architectural split established in PR-E1.
 *
 * See specs/data-separation.md § 5 + specs/decoupling-migration.md
 * § Post-4a Roadmap PR-E.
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
                            "@/*",
                            "apps/web/*",
                            "apps/mobile/*",
                            "apps/core-api/*",
                            "@vox-pop/core",
                            "@vox-pop/core/*",
                            "../../apps/web/**",
                            "../../apps/mobile/**",
                            "../../apps/core-api/**",
                            "firebase-admin",
                            "firebase-admin/*",
                        ],
                        message: "Telephony must not import from other apps, from @vox-pop/core, or from firebase-admin. The data layer is reached via HTTP to core-api. See specs/data-separation.md § 5.",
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
