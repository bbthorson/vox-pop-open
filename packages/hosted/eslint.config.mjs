import js from "@eslint/js";
import tseslint from "typescript-eslint";

/**
 * ESLint config for `@vox-pop/hosted`.
 *
 * The central rule is the **dependency arrow invariant**: hosted must not
 * import from `apps/web/` or `apps/mobile/`. Hosted depends on core (and
 * shared), not on the web tier. Unlike `packages/core/`, hosted IS allowed
 * to import firebase / firebase-admin — that asymmetry is the whole point
 * of the core/hosted split.
 *
 * See specs/decoupling-migration.md.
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
