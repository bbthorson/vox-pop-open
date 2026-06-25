import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";
import voxPop from "../../eslint-rules/index.mjs";

/**
 * ESLint config for `@vox-pop/relationships`.
 *
 * Tier-2 service (specs/data-separation.md § 5). Like core-api it MAY use
 * `firebase-admin` (it's a Firebase-wired deployment). The dependency-arrow
 * invariant still holds: relationships must not import from `apps/web/` or
 * `apps/mobile/`. It consumes the storage-agnostic domain logic from
 * `@vox-pop/hosted` and types from `@antiphony/shared`; it should NOT import
 * `@antiphony/core` (that's the open tier-1 surface).
 *
 * `vox-pop/no-success-envelope-extras` enforces the response-envelope
 * contract — only `data` alongside `success: true` in `c.json` literals.
 */
export default [
    {
        ignores: ["dist/", "node_modules/"],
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
                            "../../apps/web/**",
                            "../../apps/mobile/**",
                        ],
                        message: "relationships must not import from apps/web or apps/mobile. Dependency arrow: clients → core ← hosted.",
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
