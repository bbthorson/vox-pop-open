import { FlatCompat } from "@eslint/eslintrc";
import js from "@eslint/js";
import tseslint from "typescript-eslint";

const compat = new FlatCompat({
    baseDirectory: import.meta.dirname,
    recommendedConfig: js.configs.recommended,
    allConfig: js.configs.all,
});

const config = [
    {
        ignores: ["out/", ".next/", "node_modules/", "next-env.d.ts"],
    },
    ...compat.extends("next/core-web-vitals"),
    ...tseslint.configs.recommended,
    {
        rules: {
            "@typescript-eslint/no-unused-vars": ["warn", {
                argsIgnorePattern: "^_",
                varsIgnorePattern: "^_",
                caughtErrorsIgnorePattern: "^_",
            }],
        },
    },
    // Marketing-purity guard (Plan D). The marketing site is a static export and
    // must stay auth/API/firebase-free. This mirrors the (marketing) route-group
    // ban in apps/web/eslint.config.mjs — kept here too so the standalone app
    // can't regress on its own. See specs/plan-d-repo-split.md § Pre-staging.
    {
        files: ["src/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["firebase", "firebase/*", "firebase-admin", "firebase-admin/*"],
                        message: "The marketing site is a static export and must stay firebase/auth-free. CTAs link into the app, which fires auth from there. See specs/plan-d-repo-split.md § Pre-staging (P2)."
                    }
                ]
            }]
        }
    },
];

export default config;
