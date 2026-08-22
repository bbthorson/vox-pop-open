import js from "@eslint/js";
import tseslint from "typescript-eslint";

/**
 * ESLint config for `@vox-pop/hosted`.
 *
 * The central rule is the **dependency arrow invariant**: hosted must not
 * import from `apps/web/` or `apps/mobile/`. Hosted depends on `@vox-pop/shared`,
 * not on the web tier.
 *
 * The old asymmetry this comment described — hosted MAY import firebase while
 * the provider-agnostic `packages/core/` may not — is gone twice over:
 * `packages/core` was deleted in Stream 4 E2, and `firebase-admin` is now
 * ESLint-banned repo-wide because it does not run on workerd.
 *
 * See specs/archive/decoupling-migration.md.
 */
export default [
    {
        ignores: ["dist/", "node_modules/"],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["@/*", "apps/web/*", "apps/mobile/*", "../../apps/**", "**/apps/web/**", "**/apps/mobile/**"],
                        message: "packages/hosted must not import from apps/web or apps/mobile. The dependency arrow points client → core ← hosted."
                    }
                ]
            }],
            "@typescript-eslint/no-explicit-any": "warn",
            "@typescript-eslint/no-unused-vars": "warn",
        },
    },
];
