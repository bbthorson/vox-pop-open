import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";
import voxPop from "../../eslint-rules/index.mjs";

/**
 * ESLint config for `@vox-pop/telephony`.
 *
 * Tier-2 dependency arrow: telephony must not import from `apps/web/`
 * or `apps/mobile/`. Cross-tier communication is HTTP only — telephony
 * calls the Vox Pop BFF over the network for the canonical
 * call-forwarding data, matching the same pattern apps/web uses.
 *
 * Twilio integration (the whole point of this service) is allowed.
 * Firebase Admin is NOT used directly — the data layer lives behind
 * the BFF.
 *
 * The `apps/core-api/*` and `@antiphony/core` patterns below are
 * belt-and-braces: both were deleted in Stream 4 E2, so nothing can
 * import them anyway. Kept so a copy-paste from an old branch fails
 * loudly rather than as a confusing module-not-found.
 *
 * See specs/data-separation.md § 5.
 *
 * `vox-pop/no-success-envelope-extras` enforces the post-Phase-4 envelope
 * contract — only `data` is allowed alongside `success: true` in `c.json`
 * object literals. See `eslint-rules/no-success-envelope-extras.mjs`.
 */
export default [
    {
        // `.wrangler/` (wrangler dev's tmp build) and `.wrangler-dist/`
        // (`npm run build:cf`) hold generated single-file bundles. Linting them
        // is meaningless and very loud — the vendored deps alone produce
        // thousands of errors against rules written for our source.
        ignores: ["dist/", "node_modules/", ".wrangler/", ".wrangler-dist/"],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        plugins: {
            "vox-pop": voxPop,
        },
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
                            "@antiphony/core",
                            "@antiphony/core/*",
                            "../../apps/web/**",
                            "../../apps/mobile/**",
                            "../../apps/core-api/**",
                            "firebase-admin",
                            "firebase-admin/*",
                        ],
                        message: "Telephony must not import from other apps, from @antiphony/core, or from firebase-admin. The data layer is reached via HTTP to the Vox Pop BFF. See specs/data-separation.md § 5.",
                    },
                ],
            }],
            "vox-pop/no-success-envelope-extras": "error",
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
